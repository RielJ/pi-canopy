/**
 * The `trees` and `nodes` tables (option1-rewrite.md, "Store"). Creating a tree writes the tree and
 * its root (node 1) in one transaction; `addNodes` numbers a batch of nodes consecutively in one
 * transaction, so two batches never share or skip a number.
 */
import { THREAD_ROLES, type ThreadRole } from "@pi-canopy/shared/threads/thread-role";
import { type TreeEngine, TreeEngineSchema } from "@pi-canopy/shared/engine/tree-engine";
import { z } from "zod";
import type { Store, StoreTx } from "@/features/store/open-store";
import { newPiNodeId, nextTreeId, type PiNodeId, PiNodeIdSchema } from "./ids";

export const NODE_STATUSES = ["running", "waiting", "idle", "closed", "interrupted"] as const;
export type NodeStatus = (typeof NODE_STATUSES)[number];

export interface TreeRow {
  id: number;
  projectId: string;
  engine: TreeEngine;
  title: string;
  createdAt: number;
  archived: boolean;
}

export interface NodeRow {
  id: PiNodeId;
  treeId: number;
  /** 1 for the root, then 2..N in creation order. */
  nodeNo: number;
  parentId: PiNodeId | undefined;
  role: ThreadRole;
  title: string;
  cwd: string | undefined;
  sessionFile: string | undefined;
  hostId: string | undefined;
  status: NodeStatus;
  createdAt: number;
  /** Where a forked node's first session comes from; it is opened from `sessionFile` after that. */
  fork: NodeFork | undefined;
  /** The fork request that created the node, if one did. */
  requestId: string | undefined;
}

export interface NodeFork {
  /** The parent's session file when the node forked. */
  readonly from: string;
  /** The pi entry the fork ends with; undefined for the source's newest entry. */
  readonly leaf?: string;
}

export interface NodeDraft {
  readonly parentId: PiNodeId;
  readonly role: ThreadRole;
  readonly title: string;
  readonly cwd?: string;
  readonly fork?: NodeFork;
  readonly requestId?: string;
}

const TreeSql = z.object({
  id: z.int(),
  project_id: z.string(),
  engine: TreeEngineSchema,
  title: z.string(),
  created_at: z.int(),
  archived: z.union([z.literal(0), z.literal(1)]),
});

const NodeSql = z.object({
  id: PiNodeIdSchema,
  tree_id: z.int(),
  node_no: z.int(),
  parent_id: PiNodeIdSchema.nullable(),
  role: z.enum(THREAD_ROLES),
  title: z.string(),
  cwd: z.string().nullable(),
  session_file: z.string().nullable(),
  host_id: z.string().nullable(),
  status: z.enum(NODE_STATUSES),
  created_at: z.int(),
  fork_from: z.string().nullable(),
  fork_leaf: z.string().nullable(),
  request_id: z.string().nullable(),
});

function toTree(raw: unknown): TreeRow {
  const row = TreeSql.parse(raw);
  return {
    id: row.id,
    projectId: row.project_id,
    engine: row.engine,
    title: row.title,
    createdAt: row.created_at,
    archived: row.archived === 1,
  };
}

function toNode(raw: unknown): NodeRow {
  const row = NodeSql.parse(raw);
  return {
    id: row.id,
    treeId: row.tree_id,
    nodeNo: row.node_no,
    parentId: row.parent_id ?? undefined,
    role: row.role,
    title: row.title,
    cwd: row.cwd ?? undefined,
    sessionFile: row.session_file ?? undefined,
    hostId: row.host_id ?? undefined,
    status: row.status,
    createdAt: row.created_at,
    fork:
      row.fork_from === null
        ? undefined
        : { from: row.fork_from, ...(row.fork_leaf === null ? {} : { leaf: row.fork_leaf }) },
    requestId: row.request_id ?? undefined,
  };
}

export class TreeRows {
  constructor(
    private readonly store: Store,
    private readonly options: {
      /** The largest Durable root id now; new tree ids go above it. */
      legacyMaxTreeId: () => number;
      now: () => number;
    },
  ) {}

  tree(id: number): TreeRow | undefined {
    const row = this.store.db.prepare("SELECT * FROM trees WHERE id = ?").get(id);
    return row === undefined ? undefined : toTree(row);
  }

  node(id: string): NodeRow | undefined {
    const row = this.store.db.prepare("SELECT * FROM nodes WHERE id = ?").get(id);
    return row === undefined ? undefined : toNode(row);
  }

  /** The node a fork request created, if it did. */
  nodeByRequest(requestId: string): NodeRow | undefined {
    const row = this.store.db.prepare("SELECT * FROM nodes WHERE request_id = ?").get(requestId);
    return row === undefined ? undefined : toNode(row);
  }

  /** Every tree, oldest first. */
  trees(): TreeRow[] {
    return this.store.db.prepare("SELECT * FROM trees ORDER BY id").all().map(toTree);
  }

  /** The tree's nodes by number. */
  nodes(treeId: number): NodeRow[] {
    return this.store.db
      .prepare("SELECT * FROM nodes WHERE tree_id = ? ORDER BY node_no")
      .all(treeId)
      .map(toNode);
  }

  /** Where the node's session lives, once a host opened it. */
  setSession(id: string, session: { sessionFile: string; hostId: string }): void {
    this.store.transaction((tx) => {
      tx.db
        .prepare("UPDATE nodes SET session_file = ?, host_id = ? WHERE id = ?")
        .run(session.sessionFile, session.hostId, id);
      tx.changed({ table: "nodes", key: id, op: "update" });
    });
  }

  /** The folder a node works in, set once before its first session opens. */
  setCwd(id: string, cwd: string): void {
    this.store.transaction((tx) => {
      const result = tx.db.prepare("UPDATE nodes SET cwd = ? WHERE id = ?").run(cwd, id);
      if (result.changes > 0) tx.changed({ table: "nodes", key: id, op: "update" });
    });
  }

  /**
   * A node moves into another folder (`start_editing`). Its next open forks `from` (its session so
   * far) into the new folder under the same pi session id, like a forked node's first open.
   * Call it only while the node's session is closed.
   */
  moveSession(id: string, move: { cwd: string; from: string }): void {
    this.store.transaction((tx) => {
      const result = tx.db
        .prepare(
          `UPDATE nodes SET cwd = ?, fork_from = ?, fork_leaf = NULL, session_file = NULL,
             host_id = NULL WHERE id = ?`,
        )
        .run(move.cwd, move.from, id);
      if (result.changes > 0) tx.changed({ table: "nodes", key: id, op: "update" });
    });
  }

  /** A move or rename, inside the caller's transaction; the tree store checks the move first. */
  updateNode(
    tx: StoreTx,
    id: string,
    change: { readonly parentId: string | undefined; readonly title: string },
  ): void {
    tx.db
      .prepare("UPDATE nodes SET parent_id = ?, title = ? WHERE id = ?")
      .run(change.parentId ?? null, change.title, id);
    tx.changed({ table: "nodes", key: id, op: "update" });
  }

  /** Archives or unarchives a tree inside the caller's transaction (Close and Reopen). */
  setArchived(tx: StoreTx, treeId: number, archived: boolean): void {
    const result = tx.db
      .prepare("UPDATE trees SET archived = ? WHERE id = ? AND archived <> ?")
      .run(archived ? 1 : 0, treeId, archived ? 1 : 0);
    if (result.changes > 0) tx.changed({ table: "trees", key: String(treeId), op: "update" });
  }

  setStatus(id: string, status: NodeStatus): void {
    this.store.transaction((tx) => {
      const result = tx.db
        .prepare("UPDATE nodes SET status = ? WHERE id = ? AND status <> ?")
        .run(status, id, status);
      if (result.changes > 0) tx.changed({ table: "nodes", key: id, op: "update" });
    });
  }

  /**
   * A new tree and its root, node 1. `within` runs in the same transaction after the inserts, so
   * its writes commit with them or not at all.
   */
  createTree(
    input: {
      readonly projectId: string;
      readonly engine: TreeEngine;
      readonly title: string;
      readonly root: { readonly role: ThreadRole; readonly title: string; readonly cwd?: string };
    },
    within?: (tx: StoreTx, created: { tree: TreeRow; root: NodeRow }) => void,
  ): { tree: TreeRow; root: NodeRow } {
    const legacyMax = this.options.legacyMaxTreeId();
    const at = this.options.now();
    return this.store.transaction((tx) => {
      const id = nextTreeId(tx.db, legacyMax);
      tx.db
        .prepare(
          "INSERT INTO trees (id, project_id, engine, title, created_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(id, input.projectId, input.engine, input.title, at);
      tx.changed({ table: "trees", key: String(id), op: "insert" });
      const root = insertNode(tx, {
        treeId: id,
        nodeNo: 1,
        parentId: undefined,
        role: input.root.role,
        title: input.root.title,
        cwd: input.root.cwd,
        at,
      });
      const tree = this.tree(id);
      if (tree === undefined) throw new Error(`tree ${id} vanished inside its transaction`);
      within?.(tx, { tree, root });
      return { tree, root };
    });
  }

  /**
   * Adds `drafts` to the tree, numbered after its last node and in order. All or none: a draft whose
   * parent is in another tree rolls back the batch.
   */
  addNodes(treeId: number, drafts: readonly NodeDraft[]): NodeRow[] {
    return this.store.transaction((tx) =>
      this.insertNodes(
        tx,
        treeId,
        drafts.map((draft) => ({ ...draft, id: newPiNodeId() })),
      ),
    );
  }

  /**
   * `addNodes` inside the caller's transaction, with ids the caller chose (`newPiNodeId`). The tree
   * store stages nodes this way, so they commit with its documents and outbox rows.
   */
  insertNodes(
    tx: StoreTx,
    treeId: number,
    drafts: readonly (NodeDraft & { readonly id: PiNodeId })[],
  ): NodeRow[] {
    const at = this.options.now();
    const row = tx.db
      .prepare("SELECT COALESCE(MAX(node_no), 0) AS last FROM nodes WHERE tree_id = ?")
      .get(treeId);
    const last = z.object({ last: z.int() }).parse(row).last;
    if (last === 0) throw new Error(`tree ${treeId} has no root`);
    return drafts.map((draft, index) =>
      insertNode(tx, {
        id: draft.id,
        treeId,
        nodeNo: last + index + 1,
        parentId: draft.parentId,
        role: draft.role,
        title: draft.title,
        cwd: draft.cwd,
        fork: draft.fork,
        requestId: draft.requestId,
        at,
      }),
    );
  }
}

function insertNode(
  tx: StoreTx,
  input: {
    id?: PiNodeId;
    treeId: number;
    nodeNo: number;
    parentId: PiNodeId | undefined;
    role: ThreadRole;
    title: string;
    cwd: string | undefined;
    fork?: NodeFork | undefined;
    requestId?: string | undefined;
    at: number;
  },
): NodeRow {
  const id = input.id ?? newPiNodeId();
  tx.db
    .prepare(
      `INSERT INTO nodes (id, tree_id, node_no, parent_id, role, title, cwd, created_at,
         fork_from, fork_leaf, request_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      input.treeId,
      input.nodeNo,
      input.parentId ?? null,
      input.role,
      input.title,
      input.cwd ?? null,
      input.at,
      input.fork?.from ?? null,
      input.fork?.leaf ?? null,
      input.requestId ?? null,
    );
  tx.changed({ table: "nodes", key: id, op: "insert" });
  return {
    id,
    treeId: input.treeId,
    nodeNo: input.nodeNo,
    parentId: input.parentId,
    role: input.role,
    title: input.title,
    cwd: input.cwd,
    sessionFile: undefined,
    hostId: undefined,
    status: "idle",
    createdAt: input.at,
    fork: input.fork,
    requestId: input.requestId,
  };
}
