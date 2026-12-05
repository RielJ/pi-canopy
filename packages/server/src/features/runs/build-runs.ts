/**
 * Build-mode runs (W7, FR-18 to FR-21, FR-23, FR-24, §12.4).
 *
 * Send (`POST /threads/:id/messages` with `mode: "build"`): one commit switches the thread to build
 * mode (never back), records the request in {@link BuildRequests}, stores the message in
 * {@link PendingBuilds}, and appends the thread to the build queue. Nothing is submitted yet.
 *
 * Busy (FR-22a), by `whenBusy` (the HTTP route reads an absent one as `steer`; internal callers
 * that pass none queue):
 * - `steer` while the thread's build run is active joins that run after its current tool round:
 *   `messages.send` with `whenBusy: "steer"`, recording the request in {@link BuildRequests} in the
 *   submitting commit, so a retry after the run ended neither queues nor sends again. A run that
 *   ends between the check and the commit makes Durable start a run with the steer input outside
 *   the queue (narrow race; the build extension and worktree are still selected).
 * - `followUp` queues the message as the thread's next build, which launches once the run ends
 *   (the scheduler starts nothing for a thread whose run is active).
 * - `interrupt` aborts the active run (build or discuss), then queues as `followUp` under the same
 *   request id. A retried interrupt finds the request in {@link BuildRequests} and does nothing, so
 *   it neither aborts the run it started nor sends twice.
 * - A thread whose build is queued but not started has nothing running: every mode, interrupt too,
 *   gets what a second build send got before FR-22a (the same request is accepted, another one is
 *   refused with "A build is already queued").
 * - An idle thread queues a build whatever `whenBusy` says.
 * - A queued build under an archived ancestor keeps its place and does not launch. A change to any
 *   thread pumps the queue, so unarchiving the ancestor launches it.
 *
 * Launch (the scheduler dequeues the thread):
 * 1. Commit the worktree location to the pending build (`location`) unless the thread already has
 *    one, so a crash and a rename before step 3 cannot make a second worktree.
 * 2. `ensureWorktree`: idempotent; a second call finds the worktree and returns its start point.
 * 3. One commit: store `{ worktree, branch, startSha }` on the thread (first launch only), select
 *    the build extension with `cwd` at the worktree, submit the message with its request id, retire
 *    the pending build and take the item off the queue. A crash before it leaves the item queued and
 *    the next boot runs the launch again; the request id keeps a retry from submitting twice.
 *
 * Retry (`POST /threads/:id/retry`) on a build thread whose run failed queues a build too, so it
 * keeps the build's slot, tools and worktree. Its pending build has `continue` set: the launch
 * submits `{ type: "continue" }` with no new user message.
 *
 * A message sent with no mode continues in the thread's mode, so a build thread keeps building. An
 * explicit `mode: "discuss"` on a build thread (§12.4) is read-only against its own branch: the
 * send selects the default extensions again (the discuss tools, which read the branch head) in its
 * own commit, and is refused while a build is queued or running. The thread stays in build mode.
 *
 * A build that cannot start (no repository, a git failure) leaves the queue and shows `Failed` with
 * the reason until the thread's next build is queued.
 *
 * Results and cleanup (FR-24 to FR-26):
 * - A dependency merge conflict on start (FR-24 abort; `ensureWorktree` leaves the worktree clean
 *   at the base) leaves the queue, records the conflict in {@link BuildConflicts} and appends a
 *   `canopy.notice` entry, in one commit. The thread shows `Needs you` (`merge_conflict`) until its
 *   next build is queued. The §12.4 mid-merge flow ("Let agent resolve" / "I resolved it") needs
 *   endpoints the shared contract does not have yet.
 * - A run end in a build thread records the branch head and the commits since the start point on
 *   the thread (`recordBuildResult`). Boot records them again for idle build threads, which covers
 *   a run that ended while the server was down.
 * - A dropped or deleted build thread loses its worktree once its run is idle
 *   (`removeWorktree`); the branch stays. Boot repeats it for retired threads (idempotent).
 *
 * Diff and Behind dep (§12.4):
 * - `diff(threadId)` is `git diff <startSha> <branch head>`: the committed work of the build, or
 *   the worktree's files against `startSha` while those edits are the thread's (`ownsWorktreeEdits`).
 * - `Behind dep`: a live build dependency's recorded head (`build.headSha`, FR-25) is not contained
 *   in this thread's start point. Nothing updates automatically. Ancestry answers are cached per
 *   (head, start) pair; the first ask runs git and the status follows when it answers.
 */
import { setMode } from "@/features/threads/role-model";
import { applyAgentFor } from "./agent-for";
import { agentRole } from "@pi-canopy/shared/threads/thread-role";
import type { RootPromoter } from "@/features/feature-roots/promote/promote-root";
import { integrationPath } from "@/features/feature-roots/merge/feature-git";
import { defaultGit } from "@/features/feature-roots/merge/feature-git";
import { fastForwardToTree } from "@/features/feature-roots/merge/reopen-forward";
import { createKeyedLock } from "@/lib/keyed-lock";
import { chainHold, chainKeepsWorktree, chainLocation } from "./chain/chain";
import type { Context } from "@earendil-works/chord/context";
import {
  type AgentChange,
  configure,
  type Conversation,
  type ConversationId,
  defineDoc,
  defineDocFamily,
  type Extension,
  type Harness,
  type Tx,
  type UserInput,
} from "@earendil-works/pi-durable";
import type { ImageMimeType } from "@pi-canopy/shared/api/image-attachment";
import type { QueuedMessage } from "@pi-canopy/shared/api/views";
import type { BuildQueueItem } from "@pi-canopy/shared/threads/build-queue";
import type { RunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import {
  CANOPY_NOTICE_KIND,
  type CanopyNoticeData,
} from "@pi-canopy/shared/threads/transcript-entries";
import type { Logger } from "pino";
import { buildLocation } from "@/features/build/naming";
import { type BuildLimits, BuildQueue, type ProjectOf } from "@/features/build/queue";
import {
  type BuildScheduler,
  createBuildScheduler,
  type LaunchOutcome,
} from "@/features/build/scheduler";
import {
  ensureWorktree,
  recordBuildResult,
  removeWorktree as removeBuildWorktree,
  worktreeBase,
} from "@/features/build/worktrees";
import { buildDiff, isAncestor } from "@/features/build/history";
import { isRetired, type ThreadRuntime } from "@/features/threads/lifecycle/derive-status";
import type { ProjectedThread, ThreadProjection } from "@/features/threads/views/projection";
import { isArchivedInTree } from "@/features/threads/views/views";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { prefixUserInput } from "@/features/skills/send-skills";
import { isCommitSha } from "@/lib/git/commit-sha";
import { createAncestryCache } from "./ancestry-cache";
import { closedBlocker, sendBlocker } from "./activation";
import type { MessageService, SendInput, SendResult } from "./messages";
import { dependencyNotice, prepareDependencies, type RunInstall } from "./tools/scratch-deps";

/** A queued build's message, keyed by thread id. */
export type PendingBuildDoc = {
  requestId: string;
  /** Empty for a retry (`continue`). */
  text: string;
  /** A retry of the failed run: the launch submits `continue`, not the text. */
  continue?: true;
  images?: { mimeType: ImageMimeType; data: string }[];
  /** Where the worktree goes, committed before it is created (launch step 1). */
  location?: { path: string; branch: string };
};

export const PendingBuilds = defineDocFamily<PendingBuildDoc, PendingBuildDoc>({
  kind: "canopy.pendingBuilds",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => true,
});

/** Build send idempotency, keyed by request id: a retried request adds nothing. */
export type BuildRequestDoc = { threadId: string };

export const BuildRequests = defineDocFamily<BuildRequestDoc, BuildRequestDoc>({
  kind: "canopy.buildRequests",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => true,
});

/** A build start that hit a dependency merge conflict (FR-24). */
export type BuildConflict = {
  /** The dependency branch whose merge conflicted. */
  dependency: string;
  /** The thread's build branch. */
  branch: string;
  /** Conflicted paths, relative to the worktree root. */
  files: string[];
  /** The worktree location, so the next build reuses it (it is not on the thread yet). */
  location: { path: string; branch: string };
};

/** Open conflicts by thread id. One document: there are few, and boot reads them all. */
export type BuildConflictsDoc = { threads: Record<string, BuildConflict> };

export const BuildConflicts = defineDoc<BuildConflictsDoc>({
  kind: "canopy.buildConflicts",
  version: 1,
  scope: "session",
  initial: () => ({ threads: {} }),
  checkpointWhen: () => true,
});

/** What the queued bubble shows for a waiting retry (it has no message of its own). */
export const RETRY_QUEUED_TEXT = "Retry the failed run";

/** Transcript entry kind for build notices (a merge conflict); display only, no model message. */
export const BUILD_NOTICE_KIND = CANOPY_NOTICE_KIND;

export type BuildDiff =
  | {
      readonly kind: "ok";
      readonly branch: string;
      readonly startSha: string;
      readonly headSha: string | null;
      readonly patch: string;
    }
  | { readonly kind: "not_found" }
  | { readonly kind: "conflict"; readonly message: string }
  | { readonly kind: "failed"; readonly message: string };

export type BuildRuns = {
  /** Queue a build (`mode: "build"`). */
  send(threadId: string, input: SendInput): Promise<SendResult>;
  /**
   * Queue a retry of the thread's failed build run: it launches like a build and submits
   * `continue`. Conflict when the run has not failed or the build never started.
   */
  retry(threadId: string, requestId: string): Promise<SendResult>;
  /**
   * Before a discuss send: refused while the thread's build is queued or running; otherwise the
   * change to make in the submitting commit (a build thread gets its discuss tools back).
   */
  discussGate(threadId: string): Promise<
    | {
        readonly kind: "ok";
        readonly within?: (tx: Tx, conversation: Conversation) => Promise<void>;
      }
    | Exclude<SendResult, { kind: "accepted" }>
  >;
  /** Load the queue and start what fits. Call once the run tracker is ready. */
  start(): Promise<void>;
  /** The tracker saw `threadId`'s run end. */
  runEnded(threadId: string): void;
  /**
   * The build part of the thread's runtime: queue position, why its last build could not start,
   * and an open merge conflict.
   */
  runtime(
    threadId: string,
  ): Pick<
    ThreadRuntime,
    "queuePosition" | "queuedMessage" | "lastRunFailure" | "needsYou" | "behindDep"
  >;
  /**
   * Cancel the thread's waiting build (W7.2): the queue item and its pending message leave in one
   * commit, and nothing reaches the transcript. Accepted (a no-op) when no build waits.
   */
  cancel(threadId: string): Promise<SendResult>;
  /** §12.4: the build's committed diff against its start point. */
  diff(threadId: string): Promise<BuildDiff>;
  readonly scheduler: BuildScheduler;
  stop(): void;
};

export function createBuildRuns({
  harness,
  projection,
  messages,
  dataDir,
  buildExtension,
  limits,
  projectOf,
  activeRuns,
  isRunActive,
  settings,
  log,
  context,
  runInstall,
  removeWorktree = removeBuildWorktree,
  promote,
}: {
  harness: Harness;
  projection: ThreadProjection;
  messages: MessageService;
  dataDir: string;
  buildExtension: Extension;
  /** Slot limits, read at every pump (FR-Q1, FR-Q2). Default: cap 2, no project limits. */
  limits?: () => BuildLimits;
  /** The project of a thread, for its project limit. Default: none, so every build shares one bucket. */
  projectOf?: ProjectOf;
  /** Thread ids with an active run (the run tracker). */
  activeRuns: () => Iterable<string>;
  isRunActive: (threadId: string) => boolean;
  /** A thread's effective run settings (W10.3): `buildExecution` decides queued or off-queue. */
  settings: (threadId: string) => RunSettingsView | undefined;
  log: Logger;
  context: Context;
  /** Replaces the dependency install in new worktrees; tests use it to avoid a package manager. */
  runInstall?: RunInstall;
  /**
   * Removes a finished build's worktree. Default: `removeWorktree` from `build/worktrees`. Tests
   * pass one they can hold, since `vi.mock` misses a module an earlier file in a shared worker
   * already loaded.
   */
  removeWorktree?: typeof removeBuildWorktree;
  /** Tree-roles FR-R2: a build starting in a plain root's tree promotes the root first. */
  promote?: RootPromoter;
}): BuildRuns {
  const failures = new Map<string, string>();
  const conflicts = new Map<string, BuildConflict>();
  /** Retired threads whose worktree is removed (or being removed) in this process. */
  const cleaned = new Set<string>();
  /** `isAncestor(head, start)` answers for Behind dep (§12.4). */
  const ancestry = createAncestryCache({
    check: ({ repoPath, head, start }) => {
      if (!isCommitSha(head) || !isCommitSha(start)) return Promise.resolve(undefined);
      return isAncestor({ repoPath, ancestor: head, descendant: start, context });
    },
    notify: (threadId) => changed(threadId),
    onError: (err, threadId) => log.error({ err, threadId }, "could not check a build dependency"),
  });
  /** The last head seen per build thread, so its dependents re-derive only when it moves. */
  const seenHeads = new Map<string, string | undefined>();
  /**
   * One worktree operation at a time per path: a launch making the worktree and a cleanup removing
   * it. Chain members share one path, so without this a removal whose guards ran before a reopen
   * finished under the reopened member's run (tree 841, twice).
   */
  const worktreeLock = createKeyedLock();
  /**
   * Each waiting build's message (W7.2), mirrored from `PendingBuilds` so `runtime` stays
   * synchronous. Read only while the scheduler has the thread, so a stale entry shows nothing.
   */
  const waiting = new Map<string, QueuedMessage>();

  function queuedMessageOf(pending: PendingBuildDoc): QueuedMessage {
    if (pending.continue === true) return { text: RETRY_QUEUED_TEXT, imageCount: 0 };
    return { text: pending.text, imageCount: pending.images?.length ?? 0 };
  }

  /**
   * Started builds whose input is submitted but not yet in the transcript, with the thread's message
   * count at submit. The row keeps `queuedMessage` until the count grows, so the web never sees the
   * row without the message before the transcript has it (W7.2).
   */
  const handOver = new Map<string, number>();

  function stopWaiting(threadId: string): void {
    handOver.delete(threadId);
    ancestry.forget(threadId);
    if (waiting.delete(threadId)) changed(threadId);
  }

  function handOverIfDelivered(threadId: string): void {
    const baseline = handOver.get(threadId);
    if (baseline === undefined) return;
    const thread = projection.thread(threadId);
    if (thread === undefined || thread.messageCount > baseline) stopWaiting(threadId);
  }

  /** Whether the conversation's agent has the build extension selected (its last run was a build). */
  async function buildSelected(conversationId: ConversationId): Promise<boolean> {
    const conversation = await harness.conversation(conversationId, context);
    if (conversation === undefined) return false;
    const agent = await conversation.agent(context);
    return agent.extensions.some((extension) => extension.name === buildExtension.name);
  }

  function changed(threadId: string): void {
    projection.runtimeChanged(threadId);
  }

  function fail(threadId: string, reason: string): void {
    failures.set(threadId, reason);
    log.warn({ threadId, reason }, "a build could not start");
    changed(threadId);
  }

  /**
   * Active threads with a build on record: their runs hold build slots (resumed runs too), except
   * one whose latest launch was off-queue (W10.3).
   */
  function* runningBuilds(): Iterable<{ threadId: string; offQueue: boolean }> {
    for (const threadId of activeRuns()) {
      const doc = projection.thread(threadId)?.doc;
      if (doc?.mode === "build") yield { threadId, offQueue: doc.build?.offQueue === true };
    }
  }

  /** The item leaves the queue without a run, and its pending message with it. */
  async function drop(
    item: BuildQueueItem,
    removeInTx: (tx: Tx) => Promise<void>,
    pending: PendingBuildDoc | undefined,
  ) {
    await harness.commit(async (tx) => {
      await removeInTx(tx);
      if (pending?.requestId === item.requestId) await tx.retireDoc(PendingBuilds, item.threadId);
    }, context);
    stopWaiting(item.threadId);
  }

  async function launch(
    item: BuildQueueItem,
    removeInTx: (tx: Tx) => Promise<void>,
  ): Promise<LaunchOutcome> {
    await projection.ready();
    const thread = projection.thread(item.threadId);
    const pending = await harness.snapshot(PendingBuilds, item.threadId, context);
    if (
      thread === undefined ||
      isRetired(thread.doc) ||
      thread.doc.lifecycle !== "active" ||
      pending === undefined ||
      pending.requestId !== item.requestId
    ) {
      await drop(item, removeInTx, pending);
      return { kind: "removed" };
    }
    // Close refuses while a build is queued; a launch that raced it stops here.
    const closed = closedBlocker(projection, thread);
    if (closed !== null) {
      await drop(item, removeInTx, pending);
      fail(item.threadId, closed.message);
      return { kind: "removed" };
    }
    if (promote !== undefined) {
      const promoted = await promote(thread.doc.rootId);
      if (promoted.kind === "failed") {
        await drop(item, removeInTx, pending);
        fail(item.threadId, `Could not create the feature branch: ${promoted.message}`);
        return { kind: "removed" };
      }
    }
    const rootDoc = projection.thread(thread.doc.rootId)?.doc;
    const repo = rootDoc?.repo;
    const conversation = await harness.conversation(thread.conversationId, context);
    if (repo === undefined || conversation === undefined) {
      await drop(item, removeInTx, pending);
      fail(item.threadId, "The thread's root has no repository.");
      return { kind: "removed" };
    }

    // Step 1: the location, from the thread, the pending build, or the title (first launch).
    // U6: a later chain node takes the chain's worktree and branch.
    const shared =
      thread.doc.build === undefined ? chainLocation(projection, thread.doc) : undefined;
    // Tree-roles FR-R6: a HEAD-led root builds on its feature branch, in the feature's one
    // worktree (the integration worktree), with no branch of its own and nothing to land.
    const featureBranch = rootDoc?.featureBranch;
    const ownTree =
      thread.id === thread.doc.rootId && featureBranch !== undefined
        ? {
            path: integrationPath({ dataDir, rootId: thread.id, featureBranch }),
            branch: featureBranch,
          }
        : undefined;
    let location =
      ownTree ??
      (thread.doc.build
        ? { path: thread.doc.build.worktree, branch: thread.doc.build.branch }
        : (shared ?? pending.location ?? conflicts.get(item.threadId)?.location));
    if (location === undefined) {
      const named = buildLocation({
        dataDir,
        rootId: thread.doc.rootId,
        threadId: thread.id,
        title: thread.doc.title,
      });
      if (named.kind === "invalid") {
        await drop(item, removeInTx, pending);
        fail(item.threadId, named.message);
        return { kind: "removed" };
      }
      const chosen = { path: named.path, branch: named.branch };
      await harness.commit(async (tx) => {
        const doc = await tx.doc(PendingBuilds, item.threadId, pending);
        doc.location ??= chosen;
      }, context);
      location =
        (await harness.snapshot(PendingBuilds, item.threadId, context))?.location ?? chosen;
    }

    // Step 2: the worktree (idempotent).
    const dependencies = buildDependencies(thread.doc);
    const target = location;
    const ready = await worktreeLock(target.path, () =>
      ensureWorktree({
        repoPath: repo.path,
        path: target.path,
        branch: target.branch,
        // FR-M1: a feature root's nodes start from its feature branch.
        ...worktreeBase({ baseBranch: repo.baseBranch, featureBranch: rootDoc?.featureBranch }),
        dependencies,
        context,
      }),
    );
    if (ready.kind === "failed") {
      await drop(item, removeInTx, pending);
      fail(item.threadId, ready.message);
      return { kind: "removed" };
    }
    if (ready.kind === "conflict") {
      const conflict: BuildConflict = {
        dependency: ready.dependency,
        branch: ready.branch,
        files: [...ready.files],
        location: { path: ready.path, branch: ready.branch },
      };
      await harness.commit(async (tx) => {
        await removeInTx(tx);
        await tx.retireDoc(PendingBuilds, item.threadId);
        const doc = await tx.doc(BuildConflicts);
        doc.threads[item.threadId] = conflict;
        await conversation.submit(tx, {
          type: "write",
          entry: {
            kind: BUILD_NOTICE_KIND,
            data: {
              cause: "merge_conflict",
              text: conflictText(conflict),
              dependency: conflict.dependency,
              branch: conflict.branch,
              files: conflict.files,
            } satisfies CanopyNoticeData,
          },
        });
      }, context);
      conflicts.set(item.threadId, conflict);
      stopWaiting(item.threadId);
      log.warn({ threadId: item.threadId, files: conflict.files }, "a build start conflicted");
      changed(item.threadId);
      return { kind: "removed" };
    }

    // Step 2c (tree workflow U5): a node that already landed is being rebuilt after a reopen.
    // Fast-forward its old branch to the tree tip; a diverged branch is left for `tree_sync`.
    const treeBranch = rootDoc?.featureBranch;
    if (
      thread.doc.landing?.sha !== undefined &&
      treeBranch !== undefined &&
      treeBranch !== location.branch
    ) {
      const forward = await fastForwardToTree({
        worktree: ready.path,
        treeBranch,
        git: defaultGit(context),
      });
      if (forward === "forwarded")
        log.info({ threadId: item.threadId }, "fast-forwarded to the tree tip");
    }

    // U6: a later chain node starts where the node before it stopped, so its diff is its own.
    const startSha =
      shared === undefined ? ready.startSha : await headOf(ready.path, ready.startSha, context);

    // Step 2b: a new worktree gets the lockfile's dependencies.
    const depsNote = ready.created
      ? await buildDependencyNote({
          checkout: repo.path,
          worktree: ready.path,
          runInstall,
          context,
        })
      : undefined;

    // Step 3: record, configure, submit, dequeue: one commit.
    const retrying = pending.continue === true;
    const content = retrying
      ? undefined
      : withNote(
          depsNote,
          await messages.content(conversation, {
            requestId: pending.requestId,
            text: pending.text,
            ...(pending.images === undefined ? {} : { images: pending.images }),
          }),
        );
    // The run settings (W10.3) except `maxTurns`: a build has no turn cap (spec §6.9). `null`
    // clears the discuss cap; a discuss send afterwards puts it back (`discussGate`).
    const { maxTurns: _discussCap, ...runSettings } =
      (await messages.agentChange(item.threadId, conversation)) ?? {};
    const settings: AgentChange = {
      ...runSettings,
      cwd: ready.path,
      maxTurns: null,
    };
    const baseline = projection.thread(item.threadId)?.messageCount ?? 0;
    const submitted = await harness.commit(async (tx) => {
      // Cancel (W7.2) can land while the worktree is made: then the item is gone and nothing starts.
      const queue = await tx.doc(BuildQueue);
      const still = queue.items.some(
        (queued) => queued.threadId === item.threadId && queued.requestId === item.requestId,
      );
      if (!still) return false;
      const row = await tx.doc(ThreadDocs, item.threadId, thread.doc);
      row.build ??= { branch: ready.branch, worktree: ready.path, startSha };
      row.build.requestId = pending.requestId;
      if (item.offQueue === true) row.build.offQueue = true;
      else delete row.build.offQueue;
      await configure(tx, conversation.id, settings);
      // Tree-roles FR-T3: the role's extensions plus Build tools, in one write.
      await applyAgentFor(tx, conversation.id, {
        ...agentRole(row, (id) => projection.thread(id)?.doc),
        run: "build",
      });
      await conversation.submit(
        tx,
        content === undefined
          ? { type: "continue", requestId: pending.requestId }
          : { type: "input", content, requestId: pending.requestId },
      );
      await tx.retireDoc(PendingBuilds, item.threadId);
      await clearConflictInTx(tx, item.threadId);
      await removeInTx(tx);
      return true;
    }, context);
    if (!submitted) {
      stopWaiting(item.threadId);
      log.info({ threadId: item.threadId }, "a build was cancelled before it started");
      return { kind: "removed" };
    }
    // The waiting message stays on the row until the transcript holds it (W7.2). A retry adds no
    // message to wait for.
    if (retrying) stopWaiting(item.threadId);
    else {
      handOver.set(item.threadId, baseline);
      handOverIfDelivered(item.threadId);
    }
    if (conflicts.delete(item.threadId)) changed(item.threadId);
    log.info({ threadId: item.threadId, branch: ready.branch }, "build started");
    return { kind: "started" };
  }

  async function clearConflictInTx(tx: Tx, threadId: string): Promise<void> {
    if (!conflicts.has(threadId)) return;
    const doc = await tx.doc(BuildConflicts);
    delete doc.threads[threadId];
  }

  /** FR-25: the branch head and the commits since the start point, onto the thread. */
  async function recordResult(threadId: string): Promise<void> {
    const thread = projection.thread(threadId);
    const build = thread?.doc.build;
    const repo = thread === undefined ? undefined : projection.thread(thread.doc.rootId)?.doc.repo;
    if (thread === undefined || build === undefined || repo === undefined) return;
    if (!isCommitSha(build.startSha)) return;
    const result = await recordBuildResult({
      repoPath: repo.path,
      branch: build.branch,
      startSha: build.startSha,
      context,
    });
    if (result.kind === "failed") {
      log.warn({ threadId, message: result.message }, "could not record a build result");
      return;
    }
    const commits = result.commits.map((commit) => commit.sha);
    const same =
      build.headSha === result.headSha &&
      build.commits !== undefined &&
      build.commits.length === commits.length &&
      build.commits.every((sha, index) => sha === commits[index]);
    if (same) return;
    await harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, threadId, thread.doc);
      if (row.build === undefined) return;
      row.build.headSha = result.headSha;
      row.build.commits = commits;
    }, context);
  }

  /**
   * FR-26: a retired or Done build thread loses its worktree once its run is idle; the branch
   * stays. A Done thread keeps a worktree with uncommitted work, so nothing the agent wrote is
   * lost. A reopened thread's next build recreates the worktree at the same start point
   * (`ensureWorktree` resumes the existing branch).
   */
  async function cleanUp(threadId: string): Promise<void> {
    // The boot scan emits each thread as it loads; until it is done a chain member read here may
    // have no loaded siblings, and the chain guard would let its shared worktree go.
    await projection.ready();
    const doc = projection.thread(threadId)?.doc;
    const location = doc?.build?.worktree ?? conflicts.get(threadId)?.location.path;
    if (location === undefined) return;
    // The guards are read inside the lock, after any launch that got there first has made its
    // worktree and reopened its thread.
    await worktreeLock(location, () => removeIfFinished(threadId, location));
  }

  async function removeIfFinished(threadId: string, location: string): Promise<void> {
    const thread = projection.thread(threadId);
    if (thread === undefined || !isFinished(thread.doc) || cleaned.has(threadId)) return;
    const repo = projection.thread(thread.doc.rootId)?.doc.repo;
    if (repo === undefined || isRunActive(threadId)) return;
    // U6: a chain's worktree stays until its last node is finished.
    if (chainKeepsWorktree(projection, thread)) return;
    cleaned.add(threadId);
    const keepIfDirty = !isRetired(thread.doc);
    const removed = await removeWorktree({
      repoPath: repo.path,
      path: location,
      keepIfDirty,
      context,
    });
    if (removed.kind === "failed") {
      cleaned.delete(threadId);
      log.warn({ threadId, message: removed.message }, "could not remove a build worktree");
      return;
    }
    if (removed.removed) log.info({ threadId, path: location }, "build worktree removed");
    else if (removed.dirty === true)
      log.info({ threadId, path: location }, "build worktree kept: it has uncommitted changes");
  }

  function background(task: Promise<void>, what: string, threadId: string): void {
    task.catch((err: unknown) => log.error({ err, threadId }, what));
  }

  /** §12.4: a live build dependency's recorded head is not in this thread's start point. */
  function behindDep(threadId: string): boolean {
    const doc = projection.thread(threadId)?.doc;
    const start = doc?.build?.startSha;
    if (doc === undefined || start === undefined || !isCommitSha(start)) return false;
    const repo = projection.thread(doc.rootId)?.doc.repo;
    if (repo === undefined) return false;
    let behind = false;
    for (const id of doc.dependsOn) {
      const dep = projection.thread(id)?.doc;
      const head = dep?.build?.headSha;
      if (dep === undefined || isRetired(dep) || head === undefined || !isCommitSha(head)) continue;
      const contained = ancestry.contained({ repoPath: repo.path, head, start, threadId });
      if (contained === false) behind = true;
    }
    return behind;
  }

  /**
   * Whether the worktree's uncommitted files are this thread's work, so its diff shows them: a
   * build commits only when it finishes. Yes when no other live build thread shares the worktree;
   * in a shared chain worktree (U6) only for the step whose run is active, since the others'
   * edits are already committed and the live files belong to the running step.
   */
  function ownsWorktreeEdits(threadId: string, worktree: string): boolean {
    for (const other of projection.threads()) {
      if (other.id === threadId || isRetired(other.doc)) continue;
      if (other.doc.build?.worktree === worktree) return isRunActive(threadId);
    }
    return true;
  }

  /** A build thread's head moved: its dependents re-derive `Behind dep`. */
  function headChanged(threadId: string): void {
    const head = projection.thread(threadId)?.doc.build?.headSha;
    if (seenHeads.has(threadId) && seenHeads.get(threadId) === head) return;
    seenHeads.set(threadId, head);
    for (const other of projection.threads()) {
      if (other.doc.dependsOn.includes(threadId)) changed(other.id);
    }
  }

  /** FR-24: the branches of the thread's build dependencies, in `dependsOn` order. */
  function buildDependencies(doc: ThreadDoc): string[] {
    return doc.dependsOn.flatMap((id) => {
      const dep = projection.thread(id)?.doc;
      // Retired dependencies drop out (FR-12 note); a Done one still gives its branch.
      if (dep === undefined || isRetired(dep) || dep.build === undefined) return [];
      return [dep.build.branch];
    });
  }

  /** Nothing in an archived tree starts; the item waits until the ancestor is unarchived. */
  function heldByArchive(threadId: string): boolean {
    const thread = projection.thread(threadId);
    return thread !== undefined && isArchivedInTree(projection, thread);
  }

  const scheduler = createBuildScheduler({
    harness,
    context,
    log,
    ...(limits === undefined ? {} : { limits }),
    ...(projectOf === undefined ? {} : { projectOf }),
    runningBuilds,
    canStart: (item) =>
      !isRunActive(item.threadId) &&
      !heldByArchive(item.threadId) &&
      chainHold(projection, item.threadId, isRunActive) === undefined,
    launch,
    positionsChanged: (threadIds) => {
      for (const threadId of threadIds) changed(threadId);
    },
  });

  const unsubscribe = projection.subscribe((change) => {
    const thread = projection.thread(change.threadId);
    const gone = change.kind === "remove" || thread === undefined || isRetired(thread.doc);
    if (gone && scheduler.has(change.threadId)) {
      scheduler.remove(change.threadId).catch((err: unknown) => {
        log.error({ err, threadId: change.threadId }, "could not unqueue a build");
      });
    }
    // A reopened thread can be cleaned up again when it is next Done.
    if (thread !== undefined && !isFinished(thread.doc)) cleaned.delete(change.threadId);
    if (gone || (thread !== undefined && isFinished(thread.doc)))
      background(cleanUp(change.threadId), "could not clean up a build", change.threadId);
    if (gone) stopWaiting(change.threadId);
    else handOverIfDelivered(change.threadId);
    if (thread?.doc.build !== undefined) headChanged(change.threadId);
    // An unarchive can free held items; the pump is serialized and cheap when nothing fits.
    if (!gone && scheduler.queued().length > 0) scheduler.kick();
  });

  /** Queue `pending` as the thread's next build; switches the thread to build mode. */
  async function enqueue(thread: ProjectedThread, pending: PendingBuildDoc): Promise<SendResult> {
    const threadId = thread.id;
    const result = await scheduler.enqueue(
      {
        threadId,
        requestId: pending.requestId,
        enqueuedAt: Date.now(),
        ...(settings(threadId)?.buildExecution === "off_queue" ? { offQueue: true } : {}),
      },
      async (tx) => {
        const row = await tx.doc(ThreadDocs, threadId, thread.doc);
        setMode(row, "build", (id) => projection.thread(id)?.doc);
        // W5.1: a build sent to a draft activates it in the queueing commit.
        if (row.lifecycle === "draft") row.lifecycle = "active";
        await tx.doc(BuildRequests, pending.requestId, { threadId });
        // A conflict stays until the launch: its location is where the next worktree goes.
        const doc = await tx.doc(PendingBuilds, threadId, pending);
        // A member left by a build that never started (its item was dropped) is replaced.
        doc.requestId = pending.requestId;
        doc.text = pending.text;
        if (pending.images === undefined) delete doc.images;
        else doc.images = pending.images;
        if (pending.continue === undefined) delete doc.continue;
        else doc.continue = pending.continue;
      },
    );
    switch (result.kind) {
      case "queued":
        waiting.set(threadId, queuedMessageOf(pending));
        failures.delete(threadId);
        changed(threadId);
        scheduler.kick();
        return { kind: "accepted" };
      case "duplicate":
        return { kind: "accepted" };
      case "already_queued":
        return { kind: "conflict", message: "A build is already queued for this thread" };
      default: {
        const exhaustive: never = result;
        return exhaustive;
      }
    }
  }

  /** Accepted when `requestId` already queued a build for this thread; conflict for another. */
  async function seenRequest(threadId: string, requestId: string): Promise<SendResult | undefined> {
    const seen = await harness.snapshot(BuildRequests, requestId, context);
    if (seen === undefined) return undefined;
    return seen.threadId === threadId
      ? { kind: "accepted" }
      : { kind: "conflict", message: "The request id was used for another thread" };
  }

  return {
    scheduler,
    async retry(threadId, requestId) {
      await projection.ready();
      const thread = projection.thread(threadId);
      if (thread === undefined || thread.doc.deletedAt !== undefined) return { kind: "not_found" };
      const closed = closedBlocker(projection, thread);
      if (closed !== null) return closed;
      const seen = await seenRequest(threadId, requestId);
      if (seen !== undefined) return seen;
      if (
        projection.status(threadId)?.kind !== "failed" ||
        projection.runtime(threadId).lastRunFailure === null
      ) {
        return { kind: "conflict", message: "This thread has no failed run to retry." };
      }
      // A build that never started has no run to continue: its message never reached the model.
      if (failures.has(threadId)) {
        return { kind: "conflict", message: "This build never started. Send it again with Build." };
      }
      return enqueue(thread, { requestId, text: "", continue: true });
    },
    async send(threadId, input) {
      await projection.ready();
      const thread = projection.thread(threadId);
      if (thread === undefined || thread.doc.deletedAt !== undefined) return { kind: "not_found" };
      const blocker = sendBlocker(projection, thread, input.startAnyway === true);
      if (blocker !== null) return blocker;
      if (projection.thread(thread.doc.rootId)?.doc.repo === undefined) {
        return { kind: "conflict", message: "The thread's root has no repository to build in" };
      }
      const seen = await seenRequest(threadId, input.requestId);
      if (seen !== undefined) return seen;
      // FR-22a: what a send to a busy build thread does (see the module comment).
      if (!scheduler.has(threadId) && isRunActive(threadId)) {
        if (input.whenBusy === "steer" && (await buildSelected(thread.conversationId))) {
          return messages.send(threadId, { ...input, whenBusy: "steer" }, async (tx) => {
            await tx.doc(BuildRequests, input.requestId, { threadId });
          });
        }
        if (input.whenBusy === "interrupt") await messages.abort(threadId);
      }
      return enqueue(thread, {
        requestId: input.requestId,
        text: input.text,
        ...(input.images === undefined
          ? {}
          : { images: input.images.map((image) => ({ ...image })) }),
      });
    },
    async discussGate(threadId) {
      await projection.ready();
      const thread = projection.thread(threadId);
      if (thread === undefined || thread.doc.mode !== "build") return { kind: "ok" };
      if (scheduler.has(threadId)) {
        return { kind: "conflict", message: "A build is queued for this thread" };
      }
      const conversation = await harness.conversation(thread.conversationId, context);
      if (conversation === undefined) return { kind: "not_found" };
      const agent = await conversation.agent(context);
      const building = agent.extensions.some((extension) => extension.name === buildExtension.name);
      if (building && isRunActive(threadId)) {
        return { kind: "conflict", message: "A build is running in this thread" };
      }
      if (!building) return { kind: "ok" };
      return {
        kind: "ok",
        within: async (tx, target) => {
          await configure(tx, target.id, { cwd: null, maxTurns: DISCUSS_TURNS_AFTER_BUILD });
          await applyAgentFor(tx, target.id, {
            ...agentRole(thread.doc, (id) => projection.thread(id)?.doc),
            run: "discuss",
          });
        },
      };
    },
    async start() {
      await projection.ready();
      const stored = await harness.snapshot(BuildConflicts, context);
      for (const [threadId, conflict] of Object.entries(stored?.threads ?? {})) {
        conflicts.set(threadId, conflict);
        changed(threadId);
      }
      await scheduler.load();
      for (const threadId of scheduler.queued()) {
        const pending = await harness.snapshot(PendingBuilds, threadId, context);
        if (pending !== undefined) waiting.set(threadId, queuedMessageOf(pending));
      }
      await scheduler.pump();
      for (const thread of projection.threads()) {
        if (thread.doc.mode !== "build" || isRunActive(thread.id)) continue;
        if (!isRetired(thread.doc)) await recordResult(thread.id);
        if (isFinished(thread.doc)) await cleanUp(thread.id);
      }
    },
    runEnded(threadId) {
      scheduler.release(threadId);
      if (projection.thread(threadId)?.doc.mode !== "build") return;
      background(
        recordResult(threadId).then(() => cleanUp(threadId)),
        "could not finish a build run",
        threadId,
      );
    },
    runtime: (threadId) => {
      const conflict = conflicts.has(threadId);
      return {
        queuePosition: scheduler.position(threadId),
        // Kept past the start until the transcript holds the message (`handOver`).
        queuedMessage: waiting.get(threadId) ?? null,
        // A queued retry hides the conflict; the launch clears it or sets it again.
        needsYou: conflict && !scheduler.has(threadId) ? "merge_conflict" : null,
        lastRunFailure: failures.get(threadId) ?? null,
        behindDep: behindDep(threadId),
      };
    },
    async cancel(threadId) {
      await projection.ready();
      const thread = projection.thread(threadId);
      if (thread === undefined || thread.doc.deletedAt !== undefined) return { kind: "not_found" };
      await scheduler.remove(threadId, async (tx) => {
        await tx.retireDoc(PendingBuilds, threadId);
      });
      stopWaiting(threadId);
      return { kind: "accepted" };
    },
    async diff(threadId) {
      await projection.ready();
      const thread = projection.thread(threadId);
      if (thread === undefined || thread.doc.deletedAt !== undefined) return { kind: "not_found" };
      const build = thread.doc.build;
      const repo = projection.thread(thread.doc.rootId)?.doc.repo;
      if (build === undefined || repo === undefined || !isCommitSha(build.startSha)) {
        return { kind: "conflict", message: "The thread has no build" };
      }
      const live = ownsWorktreeEdits(threadId, build.worktree);
      const result = await buildDiff({
        repoPath: repo.path,
        branch: build.branch,
        startSha: build.startSha,
        ...(live ? { worktree: build.worktree } : {}),
        context,
      });
      if (result.kind === "failed") return result;
      return {
        kind: "ok",
        branch: build.branch,
        startSha: build.startSha,
        headSha: result.headSha,
        patch: result.patch,
      };
    },
    stop() {
      unsubscribe();
      ancestry.dispose();
    },
  };
}

/** The discuss turn cap a build thread goes back to (spec §6.9; `DISCUSS_MAX_TURNS`). */
const DISCUSS_TURNS_AFTER_BUILD = 30;

/**
 * Install a new build worktree's dependencies from its lockfile, so the agent does not spend a
 * turn on `pnpm install`. Never a link to the user's node_modules: a build writes there. The
 * line for the first user message, or `undefined` when the repo has no lockfile.
 */
async function buildDependencyNote(input: {
  readonly checkout: string;
  readonly worktree: string;
  readonly runInstall: RunInstall | undefined;
  readonly context: Context;
}): Promise<string | undefined> {
  const { runInstall, ...rest } = input;
  const outcome = await prepareDependencies({
    ...rest,
    link: false,
    ...(runInstall === undefined ? {} : { run: runInstall }),
  });
  return dependencyNotice(outcome, "build worktree created");
}

function withNote(note: string | undefined, content: UserInput): UserInput {
  return note === undefined ? content : prefixUserInput(`${note}\n\n`, content);
}

/** A build thread whose worktree is no longer needed: Done, dropped, or deleted. */
/** The worktree's HEAD, or `fallback` when git cannot say. */
async function headOf(worktree: string, fallback: string, context: Context): Promise<string> {
  const head = await defaultGit(context)(worktree, ["rev-parse", "HEAD"]);
  const sha = head.kind === "ok" ? head.stdout.trim() : "";
  return isCommitSha(sha) ? sha : fallback;
}

function isFinished(doc: ThreadDoc): boolean {
  return isRetired(doc) || doc.lifecycle === "completed";
}

function conflictText(conflict: BuildConflict): string {
  return `The build could not start: merging ${conflict.dependency} into ${conflict.branch} conflicted in ${conflict.files.join(", ")}. The worktree is back at its start point. Resolve the conflict on the dependency, or remove the dependency, then build again.`;
}
