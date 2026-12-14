/**
 * Close and Reopen a whole tree (`POST /threads/:id/close-tree`, `/reopen-tree`).
 *
 * Close freezes a tree in one commit: the root HEAD gets `closed` (with what Close changed, so
 * Reopen puts it back), the root HEAD and a feature's driver are archived, every `autoStart` in the
 * tree is cleared, the driver's `autoWake` goes off, and the task the driver or the root took is
 * closed (`done` → `done`, `abandoned` → `dropped`, `takenBy` kept). No lifecycle, fork group or
 * plan changes, and the task does not go through the drop path that frees it.
 *
 * Then, outside the commit, each build worktree in the tree is shelved (`close-git.ts`): its
 * uncommitted work becomes a WIP commit on its branch, recorded on the node, and the worktree is
 * removed; every branch stays. The feature's integration worktree is removed when it is clean; one
 * with an open merge or changes stays, reported, since a WIP commit there would land on the
 * feature branch. The git step is idempotent: a replay of the same `requestId` runs it again for
 * whatever is left.
 *
 * Reopen undoes the commit from `closed.prior`. WIP commits and removed worktrees stay as they are;
 * the next build recreates its worktree from the kept branch (`ensureWorktree`).
 *
 * Calls run one at a time, so two Closes of one tree cannot both pass the checks.
 */
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import type { Harness, Tx } from "@earendil-works/pi-durable";
import type {
  CloseTreeRequest,
  CloseTreeResponse,
  ReopenTreeResponse,
  WipCommit,
  WorktreeFailure,
} from "@pi-canopy/shared/api/endpoints";
import type { ClosedTreeView } from "@pi-canopy/shared/api/views";
import type { LiveThreadRef } from "@pi-canopy/shared/projects/project";
import type { CloseOutcome, TreeClosedPrior } from "@pi-canopy/shared/threads/thread-doc";
import type { Logger } from "pino";
import type { GitIdentity } from "@/features/build/worktrees";
import { integrationPath } from "@/features/feature-roots/merge/feature-git";
import { indexHasTask, TaskDocs, TaskIndex } from "@/features/tasks/task-docs";
import { ThreadDocs } from "@/features/threads/thread-docs";
import type { ProjectedThread } from "@/features/threads/views/projection";
import { shelveWorktree } from "./close-git";
import { TreeRequests, type TreeRequestDoc } from "./tree-requests";
import { busyMembers, type Tree, treeOf, type TreeProjection } from "./tree-members";

type Refusal =
  | { readonly kind: "not_found"; readonly message: string }
  | { readonly kind: "conflict"; readonly message: string };

export type CloseTreeResult =
  | ({ readonly kind: "closed" } & CloseTreeResponse)
  | Refusal
  /** Something in the tree runs or waits in the build queue; nothing changed. */
  | {
      readonly kind: "busy";
      readonly message: string;
      readonly liveThreads: readonly LiveThreadRef[];
    };

export type ReopenTreeResult = ({ readonly kind: "reopened" } & ReopenTreeResponse) | Refusal;

export type TreeClose = {
  close(input: { readonly threadId: string } & CloseTreeRequest): Promise<CloseTreeResult>;
  reopen(input: {
    readonly threadId: string;
    readonly requestId: string;
  }): Promise<ReopenTreeResult>;
};

const TASK_CLOSED_BY: Record<CloseOutcome, "done" | "dropped"> = {
  done: "done",
  abandoned: "dropped",
};

/** A build worktree of the tree, and the node that owns it. */
type Shelf = { readonly threadId: string; readonly branch: string; readonly path: string };

type CloseRequestDoc = Extract<TreeRequestDoc, { kind: "close" }>;

function busyMessage(live: readonly LiveThreadRef[]): string {
  const names = live.map((ref) => `"${ref.title}"`).join(", ");
  return `Stop what runs first: ${names}.`;
}

export function createTreeClose({
  harness,
  projection,
  dataDir,
  identity,
  log,
  now = Date.now,
  context = BACKGROUND_CONTEXT,
}: {
  harness: Pick<Harness, "commit" | "snapshot">;
  projection: TreeProjection & { ready(): Promise<void> };
  /** Where the feature integration worktree lives (`integrationPath`). */
  dataDir: string;
  identity?: GitIdentity;
  log?: Pick<Logger, "warn" | "info">;
  now?: () => number;
  context?: Context;
}): TreeClose {
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(run: () => Promise<T>): Promise<T> {
    const next = queue.then(run);
    queue = next.catch(() => undefined);
    return next;
  }

  /** Close the task `owner` took: its prior state, or undefined when it took none. */
  async function closeTaskInTx(
    tx: Tx,
    owner: ProjectedThread,
    closed: "done" | "dropped",
    at: number,
  ): Promise<TreeClosedPrior["tasks"][number] | undefined> {
    const taskId = owner.doc.taskId;
    if (taskId === undefined) return undefined;
    // `tx.doc` on a family member creates it when absent: read only a task the index lists.
    if (!indexHasTask(await tx.doc(TaskIndex), taskId)) return undefined;
    const task = (await tx.doc(TaskDocs, taskId, null)).task;
    if (task === null || task.takenBy !== owner.id) return undefined;
    const prior = { id: task.id, closed: task.closed, takenBy: task.takenBy };
    if (task.closed !== closed) {
      task.closed = closed;
      task.updatedAt = at;
    }
    return prior;
  }

  async function closeInTx(
    tx: Tx,
    tree: Tree,
    input: CloseTreeRequest,
    view: ClosedTreeView,
  ): Promise<void> {
    const { root, driver } = tree;
    const rootRow = await tx.doc(ThreadDocs, root.id, root.doc);
    const prior: TreeClosedPrior = {
      rootArchived: rootRow.archived,
      driver:
        driver === undefined
          ? null
          : {
              id: driver.id,
              archived: driver.doc.archived,
              autoWake: driver.doc.autoWake ?? null,
            },
      tasks: [],
      autoStart: [],
    };
    const taskClosed = TASK_CLOSED_BY[input.outcome];
    for (const owner of driver === undefined ? [root] : [driver, root]) {
      const task = await closeTaskInTx(tx, owner, taskClosed, view.at);
      if (task !== undefined && !prior.tasks.some((each) => each.id === task.id)) {
        prior.tasks.push(task);
      }
    }
    for (const member of tree.members) {
      if (member.doc.autoStart !== true) continue;
      const row = await tx.doc(ThreadDocs, member.id, member.doc);
      delete row.autoStart;
      prior.autoStart.push(member.id);
    }
    if (driver !== undefined) {
      const row = await tx.doc(ThreadDocs, driver.id, driver.doc);
      row.archived = true;
      row.autoWake = false;
    }
    rootRow.archived = true;
    rootRow.closed = {
      outcome: input.outcome,
      reason: view.reason,
      at: view.at,
      requestId: input.requestId,
      prior,
    };
    await tx.doc(TreeRequests, input.requestId, {
      kind: "close",
      rootId: root.id,
      closed: view,
      wipCommits: [],
    });
  }

  /** The build worktrees of the tree's members, read from the projection now. */
  function shelvesOf(rootId: string): Shelf[] {
    const found = treeOf(projection, rootId);
    if (found.kind !== "ok") return [];
    return found.tree.members.flatMap((member) => {
      const build = member.doc.build;
      return build === undefined
        ? []
        : [{ threadId: member.id, branch: build.branch, path: build.worktree }];
    });
  }

  /** Record a WIP commit on the node and on the request, in one commit. */
  async function recordWip(input: {
    readonly requestId: string;
    readonly request: CloseRequestDoc;
    readonly wip: WipCommit;
  }): Promise<void> {
    const { requestId, request, wip } = input;
    await harness.commit(async (tx) => {
      const thread = projection.thread(wip.threadId);
      if (thread !== undefined) {
        const row = await tx.doc(ThreadDocs, wip.threadId, thread.doc);
        if (row.build !== undefined) {
          row.build.headSha = wip.sha;
          if (!(row.build.commits ?? []).includes(wip.sha)) {
            row.build.commits = [...(row.build.commits ?? []), wip.sha];
          }
        }
      }
      const doc = await tx.doc(TreeRequests, requestId, request);
      if (doc.kind === "close" && !doc.wipCommits.some((each) => each.sha === wip.sha)) {
        doc.wipCommits = [...doc.wipCommits, wip];
      }
    }, context);
  }

  /** The integration worktree goes only when clean; WIP there would land on the feature branch. */
  async function removeIntegration(root: ProjectedThread): Promise<WorktreeFailure | undefined> {
    const { repo, featureBranch } = root.doc;
    if (repo === undefined || featureBranch === undefined) return undefined;
    const path = integrationPath({ dataDir, rootId: root.id, featureBranch });
    const shelved = await shelveWorktree({
      repoPath: repo.path,
      path,
      context,
      ...(identity === undefined ? {} : { identity }),
      onlyWhenClean: true,
    });
    if (shelved.kind === "ok") return undefined;
    return { threadId: root.id, message: shelved.message };
  }

  /** Close's git step: shelve every worktree of the tree. Safe to run again. */
  async function shelveAll(
    request: CloseRequestDoc,
    requestId: string,
  ): Promise<WorktreeFailure[]> {
    const root = projection.thread(request.rootId);
    const repoPath = root?.doc.repo?.path;
    const failures: WorktreeFailure[] = [];
    if (root === undefined || repoPath === undefined) return failures;
    for (const shelf of shelvesOf(request.rootId)) {
      const shelved = await shelveWorktree({
        repoPath,
        path: shelf.path,
        context,
        ...(identity === undefined ? {} : { identity }),
      });
      if (shelved.kind === "failed") {
        log?.warn({ threadId: shelf.threadId, message: shelved.message }, "close: worktree kept");
        failures.push({ threadId: shelf.threadId, message: shelved.message });
        continue;
      }
      if (shelved.wip !== undefined) {
        await recordWip({
          requestId,
          request,
          wip: { threadId: shelf.threadId, branch: shelf.branch, sha: shelved.wip },
        });
      }
    }
    const integration = await removeIntegration(root);
    if (integration !== undefined) failures.push(integration);
    return failures;
  }

  async function finishClose(
    request: CloseRequestDoc,
    requestId: string,
  ): Promise<CloseTreeResult> {
    // A replay after Reopen touches no worktree: the tree may be building again.
    const root = projection.thread(request.rootId);
    const failures =
      root?.doc.closed?.requestId === requestId ? await shelveAll(request, requestId) : [];
    const after = await harness.snapshot(TreeRequests, requestId, context);
    const wipCommits = after?.kind === "close" ? after.wipCommits : request.wipCommits;
    return {
      kind: "closed",
      rootId: request.rootId,
      closed: request.closed,
      wipCommits: [...wipCommits],
      worktreeFailures: failures,
    };
  }

  async function close(
    input: { readonly threadId: string } & CloseTreeRequest,
  ): Promise<CloseTreeResult> {
    await projection.ready();
    const earlier = await harness.snapshot(TreeRequests, input.requestId, context);
    if (earlier !== undefined) {
      if (earlier.kind !== "close") {
        return { kind: "conflict", message: "The request id was used for a Reopen" };
      }
      return finishClose(earlier, input.requestId);
    }
    const found = treeOf(projection, input.threadId);
    if (found.kind !== "ok") return found;
    const { tree } = found;
    if (tree.root.doc.closed !== undefined) {
      return { kind: "conflict", message: `"${tree.root.doc.title}" is already closed.` };
    }
    const live = busyMembers(projection, tree);
    if (live.length > 0) return { kind: "busy", message: busyMessage(live), liveThreads: live };
    const reason = input.reason === undefined || input.reason === "" ? null : input.reason;
    const view: ClosedTreeView = {
      rootId: tree.root.id,
      outcome: input.outcome,
      reason,
      at: now(),
    };
    await harness.commit((tx) => closeInTx(tx, tree, input, view), context);
    log?.info({ rootId: tree.root.id, outcome: input.outcome }, "closed the tree");
    const request = await harness.snapshot(TreeRequests, input.requestId, context);
    if (request?.kind !== "close") throw new Error(`close ${input.requestId} left no record`);
    return finishClose(request, input.requestId);
  }

  async function reopenInTx(tx: Tx, root: ProjectedThread, requestId: string): Promise<void> {
    const rootRow = await tx.doc(ThreadDocs, root.id, root.doc);
    const closed = rootRow.closed;
    if (closed === undefined) return;
    const { prior } = closed;
    const closedAs = TASK_CLOSED_BY[closed.outcome];
    for (const saved of prior.tasks) {
      if (!indexHasTask(await tx.doc(TaskIndex), saved.id)) continue;
      const task = (await tx.doc(TaskDocs, saved.id, null)).task;
      if (task === null) continue;
      // Restored only while it is as the close left it. A task someone closed another way,
      // reopened or handed to another thread since then keeps that change.
      if (task.closed !== closedAs || task.takenBy !== saved.takenBy) continue;
      task.closed = saved.closed;
      task.takenBy = saved.takenBy;
      task.updatedAt = now();
    }
    for (const id of prior.autoStart) {
      const thread = projection.thread(id);
      if (thread === undefined || thread.doc.deletedAt !== undefined) continue;
      const row = await tx.doc(ThreadDocs, id, thread.doc);
      row.autoStart = true;
    }
    if (prior.driver !== null) {
      const driver = projection.thread(prior.driver.id);
      if (driver !== undefined) {
        const row = await tx.doc(ThreadDocs, driver.id, driver.doc);
        row.archived = prior.driver.archived;
        if (prior.driver.autoWake === null) delete row.autoWake;
        else row.autoWake = prior.driver.autoWake;
      }
    }
    rootRow.archived = prior.rootArchived;
    delete rootRow.closed;
    await tx.doc(TreeRequests, requestId, { kind: "reopen", rootId: root.id });
  }

  async function reopen(input: {
    readonly threadId: string;
    readonly requestId: string;
  }): Promise<ReopenTreeResult> {
    await projection.ready();
    const earlier = await harness.snapshot(TreeRequests, input.requestId, context);
    if (earlier !== undefined) {
      return earlier.kind === "reopen"
        ? { kind: "reopened", rootId: earlier.rootId }
        : { kind: "conflict", message: "The request id was used for a Close" };
    }
    // A closed feature's driver is archived; `treeOf` finds it all the same.
    const found = treeOf(projection, input.threadId);
    if (found.kind !== "ok") return found;
    const { root } = found.tree;
    if (root.doc.closed === undefined) {
      return { kind: "conflict", message: `"${root.doc.title}" is not closed.` };
    }
    await harness.commit((tx) => reopenInTx(tx, root, input.requestId), context);
    log?.info({ rootId: root.id }, "reopened the tree");
    return { kind: "reopened", rootId: root.id };
  }

  return {
    close: (input) => serial(() => close(input)),
    reopen: (input) => serial(() => reopen(input)),
  };
}
