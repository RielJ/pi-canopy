/**
 * Close and Reopen for a tree (CP6c). Close, in order:
 *
 * 1. refuses while a node has a turn running or background work, unless the request says `force`
 *    (`busy`; then the nodes are stopped);
 * 2. freezes the tree: the Close record, then `trees.closed`;
 * 3. stops every node (abort);
 * 4. shelves every worktree core made for the tree: uncommitted work becomes a WIP commit on the
 *    node's branch, the folder goes, the branch stays.
 *
 * The same `requestId` again repeats steps 3 and 4, so a worktree left behind is retried. Reopen
 * clears the freeze; a node's worktree comes back when it next needs one (CL-6).
 */
import type { LiveThreadRef } from "@pi-canopy/shared/projects/project";
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { CloseOutcome } from "@pi-canopy/shared/threads/thread-fields";
import type { ClosedTreeView } from "@pi-canopy/shared/threads/thread-summary";
import type { WipCommit, WorktreeFailure } from "@pi-canopy/shared/tree/tree-requests";
import type { Logger } from "pino";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import { shelveWorktree } from "../worktrees/worktree-git";
import type { WorktreeRecords } from "../worktrees/worktree-records";
import type { TreeCloseRecords } from "./close-records";

export type CloseResult =
  | {
      readonly kind: "closed";
      readonly rootId: TreeId;
      readonly closed: ClosedTreeView;
      readonly wipCommits: readonly WipCommit[];
      readonly worktreeFailures: readonly WorktreeFailure[];
    }
  | { readonly kind: "busy"; readonly message: string; readonly liveThreads: LiveThreadRef[] }
  | { readonly kind: "not_found" | "conflict"; readonly message: string };

export type ReopenResult =
  | { readonly kind: "reopened"; readonly rootId: TreeId }
  | { readonly kind: "not_found" | "conflict"; readonly message: string };

export interface TreeClose {
  close(input: {
    /** The tree's HEAD thread. */
    readonly threadId: ThreadId;
    readonly requestId: string;
    readonly outcome: CloseOutcome;
    readonly reason?: string | undefined;
    readonly force?: boolean | undefined;
  }): Promise<CloseResult>;
  reopen(input: { readonly threadId: ThreadId; readonly requestId: string }): Promise<ReopenResult>;
}

export function createTreeClose({
  records,
  worktrees,
  closes,
  registry,
  log,
  now = Date.now,
}: {
  records: ThreadRecords;
  worktrees: WorktreeRecords;
  closes: TreeCloseRecords;
  registry: HarnessRegistry;
  log: Logger;
  now?: () => number;
}): TreeClose {
  /** Closes and reopens of one tree run one at a time. */
  const chains = new Map<TreeId, Promise<unknown>>();
  function serial<T>(treeId: TreeId, step: () => Promise<T>): Promise<T> {
    const next = (chains.get(treeId) ?? Promise.resolve()).then(step, step);
    const tail = next.catch(() => undefined);
    chains.set(treeId, tail);
    void tail.then(() => {
      if (chains.get(treeId) === tail) chains.delete(treeId);
    });
    return next;
  }

  const threadsOf = (treeId: TreeId): ThreadRecord[] =>
    records.listThreads({ treeId, archived: true });

  async function liveThreads(tree: { id: TreeId; harness: string }): Promise<LiveThreadRef[]> {
    const harness = registry.get(tree.harness);
    if (!harness.ok) return [];
    const live: LiveThreadRef[] = [];
    for (const thread of threadsOf(tree.id)) {
      if (thread.sessionId === null) continue;
      const activity = await harness.value.activity({ sessionId: thread.sessionId });
      if (!activity.ok || activity.value.kind === "idle") continue;
      live.push({
        id: thread.id,
        rootId: tree.id,
        title: thread.title,
        reason: activity.value.kind === "running" ? "running" : "background_run",
      });
    }
    return live;
  }

  async function stopAll(tree: { id: TreeId; harness: string }): Promise<void> {
    const harness = registry.get(tree.harness);
    if (!harness.ok) return;
    for (const thread of threadsOf(tree.id)) {
      if (thread.sessionId === null) continue;
      try {
        await harness.value.abort({ sessionId: thread.sessionId });
      } catch (err) {
        log.warn({ err, threadId: thread.id }, "stopping a node for Close failed");
      }
    }
  }

  async function shelveAll(
    treeId: TreeId,
  ): Promise<{ wipCommits: WipCommit[]; worktreeFailures: WorktreeFailure[] }> {
    const wipCommits: WipCommit[] = [];
    const worktreeFailures: WorktreeFailure[] = [];
    for (const record of worktrees.list({ treeId })) {
      const shelved = await shelveWorktree({
        repoPath: record.repoPath,
        path: record.path,
        commitWip: record.branch !== null,
      });
      if (shelved.kind === "failed") {
        worktreeFailures.push({ threadId: record.threadId, message: shelved.message });
        continue;
      }
      worktrees.markRemoved({ threadId: record.threadId, kind: record.kind, at: now() });
      const thread = records.getThread(record.threadId);
      if (thread?.worktreePath === record.path) {
        records.updateThread({ id: record.threadId, patch: { worktreePath: null } });
      }
      if (shelved.wip !== undefined && record.branch !== null) {
        wipCommits.push({ threadId: record.threadId, branch: record.branch, sha: shelved.wip });
      }
    }
    return { wipCommits, worktreeFailures };
  }

  return {
    close({ threadId, requestId, outcome, reason, force }) {
      const tree = records.getTree(threadId);
      if (tree === undefined) {
        return Promise.resolve({
          kind: "not_found",
          message: `${threadId} is not the HEAD of a tree.`,
        });
      }
      return serial(tree.id, async (): Promise<CloseResult> => {
        const before = records.getTree(tree.id);
        if (before === undefined) return { kind: "not_found", message: `No tree ${tree.id}.` };
        let prior = closes.get(tree.id);
        if (before.closed !== null && prior?.requestId !== requestId) {
          return { kind: "conflict", message: "This tree is already closed." };
        }
        if (before.closed === null) {
          if (force !== true) {
            const live = await liveThreads(before);
            if (live.length > 0) {
              return {
                kind: "busy",
                message: "A thread of this tree is still running. Closing the tree stops it.",
                liveThreads: live,
              };
            }
          }
          prior = { requestId, wipCommits: [], worktreeFailures: [] };
          closes.save({ treeId: tree.id, record: prior });
          closes.clearReopen(tree.id);
          records.updateTree({
            id: tree.id,
            patch: { closed: { outcome, reason: reason ?? null, at: now() } },
          });
        }
        if (prior === undefined)
          return { kind: "conflict", message: "This tree is already closed." };

        await stopAll(before);
        const shelved = await shelveAll(tree.id);
        const known = new Set(prior.wipCommits.map((wip) => wip.sha));
        const done = {
          requestId: prior.requestId,
          wipCommits: [
            ...prior.wipCommits,
            ...shelved.wipCommits.filter((wip) => !known.has(wip.sha)),
          ],
          worktreeFailures: shelved.worktreeFailures,
        };
        closes.save({ treeId: tree.id, record: done });
        const closed = records.getTree(tree.id)?.closed;
        if (closed === null || closed === undefined) {
          return { kind: "conflict", message: "This tree was reopened." };
        }
        log.info({ treeId: tree.id, wip: done.wipCommits.length }, "tree closed");
        return {
          kind: "closed",
          rootId: tree.id,
          closed: {
            rootId: tree.id,
            outcome: closed.outcome,
            reason: closed.reason,
            at: closed.at,
          },
          wipCommits: done.wipCommits,
          worktreeFailures: done.worktreeFailures,
        };
      });
    },

    reopen({ threadId, requestId }) {
      const tree = records.getTree(threadId);
      if (tree === undefined) {
        return Promise.resolve({
          kind: "not_found",
          message: `${threadId} is not the HEAD of a tree.`,
        });
      }
      return serial(tree.id, async (): Promise<ReopenResult> => {
        const current = records.getTree(tree.id);
        if (current === undefined) return { kind: "not_found", message: `No tree ${tree.id}.` };
        if (current.closed === null) {
          return closes.lastReopen(tree.id) === requestId
            ? { kind: "reopened", rootId: tree.id }
            : { kind: "conflict", message: "This tree is not closed." };
        }
        closes.remove(tree.id);
        closes.saveReopen({ treeId: tree.id, requestId });
        records.updateTree({ id: tree.id, patch: { closed: null } });
        log.info({ treeId: tree.id }, "tree reopened");
        return { kind: "reopened", rootId: tree.id };
      });
    },
  };
}
