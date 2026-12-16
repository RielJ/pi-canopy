/**
 * Engine-neutral storage for canopy tools (option1-rewrite.md R5). Durable trees keep their rows in
 * Durable documents; pi trees keep them in `canopy.sqlite` (`docs`, `nodes`, `outbox`). A tool
 * written against this port runs on both.
 *
 * Every method is async because Durable reads are. Writes happen only inside `transact`, so a
 * state change and the messages it causes commit together (the outbox rule).
 */
import type { ThreadRole } from "@pi-canopy/shared/threads/thread-role";
import type { z } from "zod";
import type { NodeDelivery } from "./node-engine";

/** A kind of stored document and the schema every read validates against. */
export interface DocKind<T> {
  readonly kind: string;
  readonly schema: z.ZodType<T>;
}

export function docKind<T>(kind: string, schema: z.ZodType<T>): DocKind<T> {
  return { kind, schema };
}

/** Where a document lives: `scope` is usually a tree or project id, `key` unique inside it. */
export interface DocKey {
  readonly scope: string;
  readonly key: string;
}

/** A node as tools see it, on either engine. */
export interface NodeRecord {
  readonly id: string;
  /** The tree's root node id. */
  readonly treeId: string;
  readonly parentId: string | undefined;
  readonly projectId: string | undefined;
  readonly title: string;
  readonly role: ThreadRole;
}

export interface StoredEntry<T> {
  readonly key: string;
  readonly value: T;
}

export interface TreeReader {
  /** Undefined for an unknown or deleted node. */
  node(nodeId: string): Promise<NodeRecord | undefined>;
  /** The nodes of the tree whose root is `treeId`, root first, then in creation order. */
  members(treeId: string): Promise<NodeRecord[]>;
  /** The root of every tree in `projectId` that is not archived. */
  heads(projectId: string): Promise<NodeRecord[]>;
  /** Undefined when the document is missing. A stored value that fails `kind.schema` throws. */
  read<T>(kind: DocKind<T>, key: DocKey): Promise<T | undefined>;
  /** Every document of `kind` in `scope`, by key. A value that fails `kind.schema` throws. */
  list<T>(kind: DocKind<T>, scope: string): Promise<StoredEntry<T>[]>;
}

/** A node to add below `parentId`, in the parent's tree and working directory. */
export interface NewNode {
  readonly parentId: string;
  readonly role: ThreadRole;
  readonly title: string;
}

/** What `updateNode` changes; a field left out keeps its value. */
export interface NodeChange {
  /** A node of the same tree, not the node itself or one below it. */
  readonly parentId?: string;
  readonly title?: string;
}

/**
 * Throws when `node` may not move under `parentId`: see `TreeTx.updateNode`. For store
 * implementations; `recordOf` reads the transaction's view.
 */
export function assertMovable(
  recordOf: (id: string) => NodeRecord | undefined,
  node: NodeRecord,
  parentId: string,
): void {
  if (node.parentId === undefined) throw new Error(`node ${node.id} is a tree's root`);
  let at = recordOf(parentId);
  if (at === undefined) throw new Error(`no node ${parentId}`);
  if (at.treeId !== node.treeId) throw new Error(`node ${parentId} is in another tree`);
  while (at !== undefined) {
    if (at.id === node.id) throw new Error(`node ${parentId} is ${node.id} or below it`);
    at = at.parentId === undefined ? undefined : recordOf(at.parentId);
  }
}

/** Reads see the transaction's own writes. */
export interface TreeTx extends TreeReader {
  /** Adds a node; it commits with the rest of the transaction. An unknown parent throws. */
  addNode(node: NewNode): Promise<NodeRecord>;
  /**
   * Moves or renames a node; it commits with the rest of the transaction. Throws for an unknown
   * node or parent, a new parent in another tree or below the node, and for a tree's root.
   */
  updateNode(nodeId: string, change: NodeChange): Promise<NodeRecord>;
  put<T>(kind: DocKind<T>, key: DocKey, value: T): Promise<void>;
  remove<T>(kind: DocKind<T>, key: DocKey): Promise<void>;
  /** Queues a message for a node. It is sent after the commit, and never when the write throws. */
  send(delivery: NodeDelivery): Promise<void>;
}

export interface TreeStore extends TreeReader {
  /**
   * Runs `write` as one transaction: every `put`, `remove` and `send` in it commits together, and
   * none does when `write` throws (the error is rethrown).
   */
  transact<R>(write: (tx: TreeTx) => Promise<R>): Promise<R>;
}
