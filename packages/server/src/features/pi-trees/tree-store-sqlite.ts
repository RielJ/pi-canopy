/**
 * {@link TreeStore} over `canopy.sqlite` for pi-engine trees (option1-rewrite.md R5). Documents live
 * in `docs`, nodes in `nodes`, and `send` writes `outbox` rows that the dispatcher delivers after the
 * commit.
 *
 * `transact` takes an async body but SQLite transactions here are synchronous, so the body runs
 * against a staged overlay and the overlay is applied in one `BEGIN IMMEDIATE` transaction once the
 * body resolves. Bodies run one at a time (one writer, like the memory store); a body that throws
 * applies nothing. Keep bodies short: a slow one holds up every other tree write.
 */
import { z } from "zod";
import type { NodeDelivery } from "@/features/engine/ports/node-engine";
import type {
  DocKey,
  DocKind,
  NodeRecord,
  TreeStore,
  TreeTx,
} from "@/features/engine/ports/tree-store";
import { createDocsRepo, type DocSpec } from "@/features/store/docs-repo";
import type { Store, StoreTx } from "@/features/store/open-store";
import type { TreeRows } from "./tree-rows";

/** Reads a row's stored value without its kind's schema, so a write can replace a bad row. */
const Raw: DocSpec<unknown> = { kind: "", schema: z.unknown() };

const slot = (kind: string, { scope, key }: DocKey) => JSON.stringify([kind, scope, key]);

type Staged =
  | { readonly op: "put"; readonly kind: string; readonly key: DocKey; readonly value: unknown }
  | { readonly op: "remove"; readonly kind: string; readonly key: DocKey };

export interface SqliteTreeStore extends TreeStore {
  /**
   * Like `transact`, and `apply` runs inside the same SQLite transaction after the staged writes,
   * with the body's result. The tool router stores a call's result this way.
   */
  transactWith<R>(
    write: (tx: TreeTx) => Promise<R>,
    apply: (sql: StoreTx, result: R) => void,
  ): Promise<R>;
}

export function sqliteTreeStore({
  store,
  rows,
  now = Date.now,
}: {
  readonly store: Store;
  readonly rows: TreeRows;
  readonly now?: () => number;
}): SqliteTreeStore {
  const docs = createDocsRepo({ db: store.db, now });
  const insertOutbox = store.db.prepare(
    `INSERT INTO outbox (node_id, request_id, kind, payload, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  );
  let queue: Promise<unknown> = Promise.resolve();

  function nodeRecord(nodeId: string): NodeRecord | undefined {
    const row = rows.node(nodeId);
    if (row === undefined) return undefined;
    const tree = rows.tree(row.treeId);
    const root = row.nodeNo === 1 ? row : rows.nodes(row.treeId)[0];
    if (tree === undefined || root === undefined) return undefined;
    return {
      id: row.id,
      treeId: root.id,
      parentId: row.parentId,
      projectId: tree.projectId,
      title: row.title,
      role: row.role,
    };
  }

  function readStored<T>(kind: DocKind<T>, key: DocKey): T | undefined {
    const stored = docs.read({ ...Raw, kind: kind.kind }, key);
    return stored === null ? undefined : kind.schema.parse(stored.value);
  }

  function applyStaged(sql: StoreTx, staged: Iterable<Staged>, sent: readonly NodeDelivery[]) {
    for (const change of staged) {
      const spec = { ...Raw, kind: change.kind };
      const version = docs.read(spec, change.key)?.version ?? null;
      if (change.op === "put") {
        docs.write(sql, spec, change.key, { value: change.value, expectedVersion: version });
      } else if (version !== null) {
        docs.remove(sql, spec, change.key, { expectedVersion: version });
      }
    }
    const at = now();
    for (const delivery of sent) {
      insertOutbox.run(
        delivery.nodeId,
        delivery.requestId,
        delivery.kind,
        JSON.stringify({ text: delivery.text }),
        at,
        at,
      );
      sql.changed({ table: "outbox", key: delivery.requestId, op: "insert" });
    }
  }

  function transactWith<R>(
    write: (tx: TreeTx) => Promise<R>,
    apply: (sql: StoreTx, result: R) => void,
  ): Promise<R> {
    const run = queue.then(async () => {
      const staged = new Map<string, Staged>();
      const sent: NodeDelivery[] = [];
      const tx: TreeTx = {
        node: async (id) => nodeRecord(id),
        read: async (kind, key) => {
          const change = staged.get(slot(kind.kind, key));
          if (change === undefined) return readStored(kind, key);
          return change.op === "remove" ? undefined : kind.schema.parse(change.value);
        },
        put: async (kind, key, value) => {
          staged.set(slot(kind.kind, key), {
            op: "put",
            kind: kind.kind,
            key,
            value: kind.schema.parse(value),
          });
        },
        remove: async (kind, key) => {
          staged.set(slot(kind.kind, key), { op: "remove", kind: kind.kind, key });
        },
        send: async (delivery) => {
          sent.push(delivery);
        },
      };
      const result = await write(tx);
      store.transaction((sql) => {
        applyStaged(sql, staged.values(), sent);
        apply(sql, result);
      });
      return result;
    });
    queue = run.catch(() => undefined);
    return run;
  }

  return {
    node: async (id) => nodeRecord(id),
    read: async (kind, key) => readStored(kind, key),
    transact: (write) => transactWith(write, () => undefined),
    transactWith,
  };
}
