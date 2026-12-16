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
import { enqueueDeliveries } from "@/features/engine/outbox/outbox";
import type { NodeDelivery } from "@/features/engine/ports/node-engine";
import {
  assertMovable,
  type DocKey,
  type DocKind,
  type NodeRecord,
  type StoredEntry,
  type TreeStore,
  type TreeTx,
} from "@/features/engine/ports/tree-store";
import { createDocsRepo, type DocSpec } from "@/features/store/docs-repo";
import type { Store, StoreTx } from "@/features/store/open-store";
import { newPiNodeId, type PiNodeId, PiNodeIdSchema } from "./ids";
import type { TreeRows } from "./tree-rows";

/** Reads a row's stored value without its kind's schema, so a write can replace a bad row. */
const Raw: DocSpec<unknown> = { kind: "", schema: z.unknown() };

const slot = (kind: string, { scope, key }: DocKey) => JSON.stringify([kind, scope, key]);

type Staged =
  | { readonly op: "put"; readonly kind: string; readonly key: DocKey; readonly value: unknown }
  | { readonly op: "remove"; readonly kind: string; readonly key: DocKey };

/**
 * A node with what `addNode` copies to its children. Not its folder: the node runtime gives a
 * child its folder when it first opens (`prepareNodeFolder`), cutting a worktree for a build child.
 */
interface Placed {
  readonly id: PiNodeId;
  readonly record: NodeRecord;
  /** The `trees` row id. */
  readonly treeNo: number;
}

/** A node `addNode` created; its row is inserted at commit. */
interface StagedNode extends Placed {
  readonly parentId: PiNodeId;
}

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

  /** The stored documents with `staged` laid over them, by key. */
  function listStored<T>(
    kind: DocKind<T>,
    scope: string,
    staged: ReadonlyMap<string, Staged> = new Map(),
  ): StoredEntry<T>[] {
    const values = new Map<string, unknown>();
    for (const stored of docs.list({ ...Raw, kind: kind.kind }, scope)) {
      values.set(stored.key, stored.value);
    }
    for (const change of staged.values()) {
      if (change.kind !== kind.kind || change.key.scope !== scope) continue;
      if (change.op === "remove") values.delete(change.key.key);
      else values.set(change.key.key, change.value);
    }
    return [...values.keys()]
      .toSorted()
      .map((key) => ({ key, value: kind.schema.parse(values.get(key)) }));
  }

  function committedNode(nodeId: string): Placed | undefined {
    const row = rows.node(nodeId);
    const record = nodeRecord(nodeId);
    if (row === undefined || record === undefined) return undefined;
    return { id: row.id, record, treeNo: row.treeId };
  }

  function members(treeId: string): NodeRecord[] {
    const root = rows.node(treeId);
    if (root === undefined || root.nodeNo !== 1) return [];
    return rows.nodes(root.treeId).flatMap((row) => nodeRecord(row.id) ?? []);
  }

  function heads(projectId: string): NodeRecord[] {
    return rows
      .trees()
      .filter((tree) => tree.projectId === projectId && !tree.archived)
      .flatMap((tree) => {
        const root = rows.nodes(tree.id)[0];
        return root === undefined ? [] : (nodeRecord(root.id) ?? []);
      });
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
    enqueueDeliveries(sql, sent, now());
  }

  function transactWith<R>(
    write: (tx: TreeTx) => Promise<R>,
    apply: (sql: StoreTx, result: R) => void,
  ): Promise<R> {
    const run = queue.then(async () => {
      const staged = new Map<string, Staged>();
      const stagedNodes: StagedNode[] = [];
      const sent: NodeDelivery[] = [];
      /** Moves and renames of committed nodes, by id. */
      const updated = new Map<string, NodeRecord>();
      const stagedNode = (id: string) => stagedNodes.find((node) => node.id === id);
      const recordOf = (id: string) => stagedNode(id)?.record ?? updated.get(id) ?? nodeRecord(id);
      const tx: TreeTx = {
        node: async (id) => recordOf(id),
        members: async (treeId) => [
          ...members(treeId).map((node) => updated.get(node.id) ?? node),
          ...stagedNodes.filter((node) => node.record.treeId === treeId).map((n) => n.record),
        ],
        updateNode: async (nodeId, change) => {
          const node = recordOf(nodeId);
          if (node === undefined) throw new Error(`no node ${nodeId}`);
          if (change.parentId !== undefined) assertMovable(recordOf, node, change.parentId);
          const next: NodeRecord = {
            ...node,
            ...(change.parentId === undefined ? {} : { parentId: change.parentId }),
            ...(change.title === undefined ? {} : { title: change.title }),
          };
          const index = stagedNodes.findIndex((each) => each.id === nodeId);
          const staged = stagedNodes[index];
          if (staged !== undefined) {
            stagedNodes[index] = {
              ...staged,
              parentId: PiNodeIdSchema.parse(next.parentId),
              record: next,
            };
          } else {
            updated.set(nodeId, next);
          }
          return next;
        },
        heads: async (projectId) => heads(projectId),
        addNode: async ({ parentId, role, title }) => {
          const parent = stagedNode(parentId) ?? committedNode(parentId);
          if (parent === undefined) throw new Error(`no node ${parentId}`);
          const id = newPiNodeId();
          const node: StagedNode = {
            id,
            parentId: parent.id,
            record: {
              id,
              treeId: parent.record.treeId,
              parentId: parent.id,
              projectId: parent.record.projectId,
              title,
              role,
            },
            treeNo: parent.treeNo,
          };
          stagedNodes.push(node);
          return node.record;
        },
        list: async (kind, scope) => listStored(kind, scope, staged),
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
        for (const node of stagedNodes) {
          const { id, parentId, record } = node;
          rows.insertNodes(sql, node.treeNo, [
            { id, parentId, role: record.role, title: record.title },
          ]);
        }
        for (const node of updated.values()) {
          rows.updateNode(sql, node.id, { parentId: node.parentId, title: node.title });
        }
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
    members: async (treeId) => members(treeId),
    heads: async (projectId) => heads(projectId),
    read: async (kind, key) => readStored(kind, key),
    list: async (kind, scope) => listStored(kind, scope),
    transact: (write) => transactWith(write, () => undefined),
    transactWith,
  };
}
