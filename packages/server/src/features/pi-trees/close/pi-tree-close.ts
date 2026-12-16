/**
 * Close and Reopen for pi trees (option1-rewrite.md slice 39). The Durable `tree-close` routes hand
 * a `pt_` root here. Close on pi:
 *
 * 1. freezes the tree in one transaction: the `pi.closed` document and `trees.archived`. From then
 *    on the outbox swallows messages to the tree's nodes (`children/dropped-engine.ts`);
 * 2. stops every node: aborts its run and closes its session;
 * 3. shelves every build worktree with the same git code Durable Close uses (`shelveWorktree`):
 *    uncommitted work becomes a WIP commit on the node's branch, and the branch stays.
 *
 * Unlike Durable Close it does not refuse a running tree: a pi node's run is aborted instead. It
 * does refuse a tree whose nodes have background runs going (`plan_multi`, reviews, headless
 * subagents) unless the request says `force`: closing a session kills those children.
 * The same `requestId` again repeats steps 2 and 3, so a worktree left behind is retried.
 *
 * Reopen clears the document and `archived`. A build node's worktree is recreated from its kept
 * branch when its session next opens (`worktrees/node-worktree.ts`).
 */
import { type CloseOutcome, CloseOutcomeSchema } from "@pi-canopy/shared/threads/thread-doc";
import {
  type WipCommit,
  WipCommitSchema,
  type WorktreeFailure,
  WorktreeFailureSchema,
} from "@pi-canopy/shared/api/endpoints";
import type { ClosedTreeView } from "@pi-canopy/shared/api/views";
import type { LiveThreadRef } from "@pi-canopy/shared/projects/project";
import { z } from "zod";
import type { Logger } from "pino";
import type { NodeEngine } from "@/features/engine/ports/node-engine";
import { type DocKey, docKind } from "@/features/engine/ports/tree-store";
import { shelveWorktree } from "@/features/tree-close/close-git";
import type { SqliteTreeStore } from "../tree-store-sqlite";
import type { TreeRows } from "../tree-rows";
import { gitKey, PiGitDocs } from "../worktrees/node-git";

export const PiClosedSchema = z.strictObject({
  requestId: z.string().min(1),
  outcome: CloseOutcomeSchema,
  reason: z.string().nullable(),
  at: z.number(),
  /** Every WIP commit a close attempt made. */
  wipCommits: z.array(WipCommitSchema),
  /** Worktrees the last attempt could not remove. */
  worktreeFailures: z.array(WorktreeFailureSchema),
});
export type PiClosed = z.infer<typeof PiClosedSchema>;

/** Keyed by the root id; present only while the tree is closed. */
export const PiClosedDocs = docKind("pi.closed", PiClosedSchema);

/** The last Reopen, so the same `requestId` again is answered instead of refused. */
export const PiReopenedDocs = docKind("pi.reopened", z.strictObject({ requestId: z.string() }));

export function closedKey(rootId: string): DocKey {
  return { scope: rootId, key: "tree" };
}

export function closedView(rootId: string, closed: PiClosed): ClosedTreeView {
  return { rootId, outcome: closed.outcome, reason: closed.reason, at: closed.at };
}

export type PiCloseResult =
  | {
      readonly kind: "closed";
      readonly rootId: string;
      readonly closed: ClosedTreeView;
      readonly wipCommits: readonly WipCommit[];
      readonly worktreeFailures: readonly WorktreeFailure[];
    }
  | {
      readonly kind: "busy";
      readonly message: string;
      readonly liveThreads: readonly LiveThreadRef[];
    }
  | { readonly kind: "not_found" | "conflict"; readonly message: string };

export type PiReopenResult =
  | { readonly kind: "reopened"; readonly rootId: string }
  | { readonly kind: "not_found" | "conflict"; readonly message: string };

export interface PiTreeCloseOptions {
  readonly rows: Pick<TreeRows, "node" | "nodes" | "setArchived">;
  /** How many background runs' processes a node has alive now. */
  readonly liveChildren?: (nodeId: string) => number;
  readonly store: SqliteTreeStore;
  readonly engine: Pick<NodeEngine, "abort">;
  /** Closes a node's session; its file stays. */
  readonly closeSession: (nodeId: string) => Promise<void>;
  readonly log: Logger;
  readonly now?: () => number;
  readonly shelve?: typeof shelveWorktree;
}

export interface PiTreeClose {
  /** True for a pi tree's root id. */
  owns(rootId: string): boolean;
  close(input: {
    readonly threadId: string;
    readonly requestId: string;
    readonly outcome: CloseOutcome;
    readonly reason?: string | undefined;
    readonly force?: boolean | undefined;
  }): Promise<PiCloseResult>;
  reopen(input: { readonly threadId: string; readonly requestId: string }): Promise<PiReopenResult>;
}

export function createPiTreeClose(options: PiTreeCloseOptions): PiTreeClose {
  const {
    rows,
    store,
    engine,
    closeSession,
    log,
    now = Date.now,
    shelve = shelveWorktree,
    liveChildren = () => 0,
  } = options;

  function backgroundBusy(rootId: string, treeNo: number): LiveThreadRef[] {
    return rows
      .nodes(treeNo)
      .filter((node) => liveChildren(node.id) > 0)
      .map((node) => ({ id: node.id, rootId, title: node.title, reason: "background_run" }));
  }

  function rootRow(threadId: string) {
    const row = rows.node(threadId);
    return row === undefined || row.parentId !== undefined ? undefined : row;
  }

  async function stopAll(treeNo: number): Promise<void> {
    for (const node of rows.nodes(treeNo)) {
      try {
        await engine.abort(node.id);
        await closeSession(node.id);
      } catch (err) {
        log.warn({ err, nodeId: node.id }, "stopping a pi node for Close failed");
      }
    }
  }

  async function shelveAll(
    rootId: string,
    treeNo: number,
  ): Promise<{ wipCommits: WipCommit[]; worktreeFailures: WorktreeFailure[] }> {
    const wipCommits: WipCommit[] = [];
    const worktreeFailures: WorktreeFailure[] = [];
    for (const node of rows.nodes(treeNo)) {
      const git = await store.read(PiGitDocs, gitKey(rootId, node.id));
      if (git?.worktree === undefined) continue;
      const result = await shelve({ repoPath: git.repoPath, path: git.worktree.path });
      if (result.kind === "failed") {
        worktreeFailures.push({ threadId: node.id, message: result.message });
      } else if (result.wip !== undefined) {
        wipCommits.push({ threadId: node.id, branch: git.branch, sha: result.wip });
      }
    }
    return { wipCommits, worktreeFailures };
  }

  return {
    owns: (rootId) => rootRow(rootId) !== undefined,

    async close({ threadId, requestId, outcome, reason, force }) {
      const root = rootRow(threadId);
      if (root === undefined) {
        return { kind: "not_found", message: `${threadId} is not the HEAD of a pi tree.` };
      }
      const key = closedKey(root.id);
      const before = await store.read(PiClosedDocs, key);
      if (before !== undefined && before.requestId !== requestId) {
        return { kind: "conflict", message: "This tree is already closed." };
      }
      if (before === undefined && force !== true) {
        const busy = backgroundBusy(root.id, root.treeId);
        if (busy.length > 0) {
          return {
            kind: "busy",
            message: "Background runs are still going in this tree. Closing it stops them.",
            liveThreads: busy,
          };
        }
      }
      const closed: PiClosed = before ?? {
        requestId,
        outcome,
        reason: reason ?? null,
        at: now(),
        wipCommits: [],
        worktreeFailures: [],
      };
      if (before === undefined) {
        await store.transactWith(
          async (tx) => {
            await tx.put(PiClosedDocs, key, closed);
            await tx.remove(PiReopenedDocs, key);
          },
          (sql) => rows.setArchived(sql, root.treeId, true),
        );
      }

      await stopAll(root.treeId);
      const shelved = await shelveAll(root.id, root.treeId);
      const known = new Set(closed.wipCommits.map((wip) => wip.sha));
      const done: PiClosed = {
        ...closed,
        wipCommits: [...closed.wipCommits, ...shelved.wipCommits.filter((w) => !known.has(w.sha))],
        worktreeFailures: shelved.worktreeFailures,
      };
      await store.transact((tx) => tx.put(PiClosedDocs, key, done));
      return {
        kind: "closed",
        rootId: root.id,
        closed: closedView(root.id, done),
        wipCommits: done.wipCommits,
        worktreeFailures: done.worktreeFailures,
      };
    },

    async reopen({ threadId, requestId }) {
      const root = rootRow(threadId);
      if (root === undefined) {
        return { kind: "not_found", message: `${threadId} is not the HEAD of a pi tree.` };
      }
      const key = closedKey(root.id);
      if ((await store.read(PiClosedDocs, key)) === undefined) {
        const last = await store.read(PiReopenedDocs, key);
        return last?.requestId === requestId
          ? { kind: "reopened", rootId: root.id }
          : { kind: "conflict", message: "This tree is not closed." };
      }
      await store.transactWith(
        async (tx) => {
          await tx.remove(PiClosedDocs, key);
          await tx.put(PiReopenedDocs, key, { requestId });
        },
        (sql) => rows.setArchived(sql, root.treeId, false),
      );
      return { kind: "reopened", rootId: root.id };
    },
  };
}
