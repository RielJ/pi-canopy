/**
 * In-memory {@link TreeStore} and {@link NodeEngine} for tool tests. `transact` stages writes and
 * applies them only when the callback resolves; `send` lands in `outbox` on commit. The engine
 * records deliveries and ignores a repeated `requestId`, like the real ones.
 */
import type { NodeDelivery, NodeEngine, NodeRunState } from "@/features/engine/ports/node-engine";
import {
  assertMovable,
  type DocKey,
  type DocKind,
  type NodeRecord,
  type StoredEntry,
  type TreeStore,
  type TreeTx,
} from "@/features/engine/ports/tree-store";
import { z } from "zod";

const slot = (kind: string, { scope, key }: DocKey) => JSON.stringify([kind, scope, key]);

export interface MemoryTreeStore extends TreeStore {
  /** Sets or replaces a node row. */
  addNode(node: NodeRecord): void;
  /** Messages committed by `send`, oldest first. */
  readonly outbox: NodeDelivery[];
  /** Every stored document as `[kind, scope, key]` → value. */
  dump(): Map<string, unknown>;
}

export function memoryTreeStore(): MemoryTreeStore {
  const nodes = new Map<string, NodeRecord>();
  const docs = new Map<string, unknown>();
  const outbox: NodeDelivery[] = [];
  let queue: Promise<unknown> = Promise.resolve();

  const readFrom =
    (view: Map<string, unknown>) =>
    async <T>(kind: DocKind<T>, key: DocKey): Promise<T | undefined> => {
      const raw = view.get(slot(kind.kind, key));
      return raw === undefined ? undefined : kind.schema.parse(raw);
    };

  const listFrom =
    (view: Map<string, unknown>) =>
    async <T>(kind: DocKind<T>, scope: string): Promise<StoredEntry<T>[]> => {
      const found: StoredEntry<T>[] = [];
      for (const [at, raw] of view) {
        const [k, s, key] = z.tuple([z.string(), z.string(), z.string()]).parse(JSON.parse(at));
        if (k === kind.kind && s === scope) found.push({ key, value: kind.schema.parse(raw) });
      }
      return found.toSorted((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    };

  const nodeReads = (view: Map<string, NodeRecord>) => ({
    node: async (id: string) => view.get(id),
    members: async (treeId: string) => [...view.values()].filter((node) => node.treeId === treeId),
    heads: async (projectId: string) =>
      [...view.values()].filter((node) => node.projectId === projectId && node.id === node.treeId),
  });
  let created = 0;

  const store: MemoryTreeStore = {
    outbox,
    addNode: (node) => void nodes.set(node.id, node),
    dump: () => new Map(docs),
    ...nodeReads(nodes),
    read: readFrom(docs),
    list: listFrom(docs),
    transact: <R>(write: (tx: TreeTx) => Promise<R>): Promise<R> => {
      // One transaction at a time, like the single SQLite writer.
      const run = queue.then(async () => {
        const staged = new Map(docs);
        const stagedNodes = new Map(nodes);
        const sent: NodeDelivery[] = [];
        const tx: TreeTx = {
          ...nodeReads(stagedNodes),
          addNode: async ({ parentId, role, title }) => {
            const parent = stagedNodes.get(parentId);
            if (parent === undefined) throw new Error(`no node ${parentId}`);
            created += 1;
            const node: NodeRecord = {
              id: `${parent.treeId}.${created}`,
              treeId: parent.treeId,
              parentId,
              projectId: parent.projectId,
              title,
              role,
            };
            stagedNodes.set(node.id, node);
            return node;
          },
          updateNode: async (nodeId, change) => {
            const node = stagedNodes.get(nodeId);
            if (node === undefined) throw new Error(`no node ${nodeId}`);
            if (change.parentId !== undefined) {
              assertMovable((id) => stagedNodes.get(id), node, change.parentId);
            }
            const updated: NodeRecord = {
              ...node,
              ...(change.parentId === undefined ? {} : { parentId: change.parentId }),
              ...(change.title === undefined ? {} : { title: change.title }),
            };
            stagedNodes.set(nodeId, updated);
            return updated;
          },
          read: readFrom(staged),
          list: listFrom(staged),
          put: async (kind, key, value) => {
            staged.set(slot(kind.kind, key), kind.schema.parse(value));
          },
          remove: async (kind, key) => {
            staged.delete(slot(kind.kind, key));
          },
          send: async (delivery) => {
            sent.push(delivery);
          },
        };
        const result = await write(tx);
        docs.clear();
        for (const [k, v] of staged) docs.set(k, v);
        for (const [k, v] of stagedNodes) nodes.set(k, v);
        outbox.push(...sent);
        return result;
      });
      queue = run.catch(() => undefined);
      return run;
    },
  };
  return store;
}

export interface MemoryNodeEngine extends NodeEngine {
  readonly delivered: NodeDelivery[];
  readonly aborted: string[];
  setState(nodeId: string, state: NodeRunState): void;
}

export function memoryNodeEngine(): MemoryNodeEngine {
  const states = new Map<string, NodeRunState>();
  const delivered: NodeDelivery[] = [];
  const aborted: string[] = [];
  return {
    delivered,
    aborted,
    setState: (nodeId, state) => void states.set(nodeId, state),
    state: async (nodeId) => states.get(nodeId),
    deliver: async (delivery) => {
      if (delivered.some((seen) => seen.requestId === delivery.requestId)) return;
      delivered.push(delivery);
    },
    abort: async (nodeId) => {
      if (states.get(nodeId) === "running") aborted.push(nodeId);
    },
  };
}
