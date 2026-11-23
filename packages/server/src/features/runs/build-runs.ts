/**
 * Build-mode runs (W7, FR-18 to FR-21, FR-23, FR-24, §12.4).
 *
 * Send (`POST /threads/:id/messages` with `mode: "build"`): one commit switches the thread to build
 * mode (never back), records the request in {@link BuildRequests}, stores the message in
 * {@link PendingBuilds}, and appends the thread to the build queue. Nothing is submitted yet.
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
 * Discuss in a build thread (§12.4) is read-only against its own branch: the send selects the
 * default extensions again (the discuss tools, which read the branch head) in its own commit, and is
 * refused while a build is queued or running.
 *
 * A build that cannot start (no repository, a git failure, a merge conflict) leaves the queue and
 * shows `Failed` with the reason until the thread's next build is queued.
 */
import type { Context } from "@earendil-works/chord/context";
import {
  type AgentChange,
  configure,
  type Conversation,
  defineDocFamily,
  type Extension,
  type Harness,
  type Tx,
} from "@earendil-works/pi-durable";
import type { BuildQueueItem, ImageMimeType, ThreadDoc } from "@pi-canopy/shared";
import type { Logger } from "pino";
import {
  buildLocation,
  type BuildScheduler,
  createBuildScheduler,
  ensureWorktree,
  type LaunchOutcome,
} from "@/features/build";
import { isRetired, type ThreadProjection, ThreadDocs } from "@/features/threads";
import type { MessageService, SendInput, SendResult } from "./messages";

/** Spend cap for a build run (spec §6.9). */
export const BUILD_MAX_TURNS = 80;

/** A queued build's message, keyed by thread id. */
export type PendingBuildDoc = {
  requestId: string;
  text: string;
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

export type BuildRuns = {
  /** Queue a build (`mode: "build"`). */
  send(threadId: string, input: SendInput): Promise<SendResult>;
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
  queuePosition(threadId: string): number | null;
  /** Why the thread's last build could not start; null when nothing failed. */
  failure(threadId: string): string | null;
  readonly scheduler: BuildScheduler;
  stop(): void;
};

export function createBuildRuns({
  harness,
  projection,
  messages,
  dataDir,
  buildExtension,
  discussExtension,
  cap,
  activeRuns,
  isRunActive,
  log,
  context,
}: {
  harness: Harness;
  projection: ThreadProjection;
  messages: MessageService;
  dataDir: string;
  buildExtension: Extension;
  /** The extension the build extension replaces (`canopy`, the discuss tools). */
  discussExtension: Extension;
  cap: () => number;
  /** Thread ids with an active run (the run tracker). */
  activeRuns: () => Iterable<string>;
  isRunActive: (threadId: string) => boolean;
  log: Logger;
  context: Context;
}): BuildRuns {
  const failures = new Map<string, string>();

  function changed(threadId: string): void {
    projection.runtimeChanged(threadId);
  }

  function fail(threadId: string, reason: string): void {
    failures.set(threadId, reason);
    log.warn({ threadId, reason }, "a build could not start");
    changed(threadId);
  }

  /** Active threads with a build on record: their runs hold build slots (resumed runs too). */
  function* runningBuilds(): Iterable<string> {
    for (const threadId of activeRuns()) {
      if (projection.thread(threadId)?.doc.mode === "build") yield threadId;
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
    const repo = projection.thread(thread.doc.rootId)?.doc.repo;
    const conversation = await harness.conversation(thread.conversationId, context);
    if (repo === undefined || conversation === undefined) {
      await drop(item, removeInTx, pending);
      fail(item.threadId, "The thread's root has no repository.");
      return { kind: "removed" };
    }

    // Step 1: the location, from the thread, the pending build, or the title (first launch).
    let location = thread.doc.build
      ? { path: thread.doc.build.worktree, branch: thread.doc.build.branch }
      : pending.location;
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
    const ready = await ensureWorktree({
      repoPath: repo.path,
      path: location.path,
      branch: location.branch,
      base: repo.baseBranch,
      dependencies,
      context,
    });
    if (ready.kind === "failed") {
      await drop(item, removeInTx, pending);
      fail(item.threadId, ready.message);
      return { kind: "removed" };
    }
    if (ready.kind === "conflict") {
      await drop(item, removeInTx, pending);
      fail(
        item.threadId,
        `Merge conflict merging ${ready.dependency} into ${ready.branch}: ${ready.files.join(", ")}`,
      );
      return { kind: "removed" };
    }

    // Step 3: record, configure, submit, dequeue: one commit.
    const content = await messages.content(conversation, {
      requestId: pending.requestId,
      text: pending.text,
      ...(pending.images === undefined ? {} : { images: pending.images }),
    });
    const defaults = await messages.missingDefaults(conversation);
    const settings: AgentChange = {
      ...(defaults?.model === undefined ? {} : { model: defaults.model }),
      extensions: { add: [buildExtension], remove: [discussExtension] },
      cwd: ready.path,
      maxTurns: BUILD_MAX_TURNS,
    };
    await harness.commit(async (tx) => {
      const row = await tx.doc(ThreadDocs, item.threadId, thread.doc);
      row.build ??= { branch: ready.branch, worktree: ready.path, startSha: ready.startSha };
      await configure(tx, conversation.id, settings);
      await conversation.submit(tx, { type: "input", content, requestId: pending.requestId });
      await tx.retireDoc(PendingBuilds, item.threadId);
      await removeInTx(tx);
    }, context);
    log.info({ threadId: item.threadId, branch: ready.branch }, "build started");
    return { kind: "started" };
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

  const scheduler = createBuildScheduler({
    harness,
    context,
    log,
    cap,
    runningBuilds,
    canStart: (threadId) => !isRunActive(threadId),
    launch,
    positionsChanged: (threadIds) => {
      for (const threadId of threadIds) changed(threadId);
    },
  });

  const unsubscribe = projection.subscribe((change) => {
    const thread = projection.thread(change.threadId);
    const gone = change.kind === "remove" || thread === undefined || isRetired(thread.doc);
    if (gone && scheduler.position(change.threadId) !== null) {
      scheduler.remove(change.threadId).catch((err: unknown) => {
        log.error({ err, threadId: change.threadId }, "could not unqueue a build");
      });
    }
  });

  return {
    scheduler,
    async send(threadId, input) {
      await projection.ready();
      const thread = projection.thread(threadId);
      if (thread === undefined || thread.doc.deletedAt !== undefined) return { kind: "not_found" };
      if (thread.doc.lifecycle !== "active") {
        return { kind: "conflict", message: `The thread is ${thread.doc.lifecycle}` };
      }
      if (projection.thread(thread.doc.rootId)?.doc.repo === undefined) {
        return { kind: "conflict", message: "The thread's root has no repository to build in" };
      }
      const seen = await harness.snapshot(BuildRequests, input.requestId, context);
      if (seen !== undefined) {
        return seen.threadId === threadId
          ? { kind: "accepted" }
          : { kind: "conflict", message: "The request id was used for another thread" };
      }
      const pending: PendingBuildDoc = {
        requestId: input.requestId,
        text: input.text,
        ...(input.images === undefined
          ? {}
          : { images: input.images.map((image) => ({ ...image })) }),
      };
      const result = await scheduler.enqueue(
        { threadId, requestId: input.requestId, enqueuedAt: Date.now() },
        async (tx) => {
          const row = await tx.doc(ThreadDocs, threadId, thread.doc);
          row.mode = "build";
          await tx.doc(BuildRequests, input.requestId, { threadId });
          const doc = await tx.doc(PendingBuilds, threadId, pending);
          // A member left by a build that never started (its item was dropped) is replaced.
          doc.requestId = pending.requestId;
          doc.text = pending.text;
          if (pending.images === undefined) delete doc.images;
          else doc.images = pending.images;
        },
      );
      switch (result.kind) {
        case "queued":
          if (failures.delete(threadId)) changed(threadId);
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
    },
    async discussGate(threadId) {
      await projection.ready();
      const thread = projection.thread(threadId);
      if (thread === undefined || thread.doc.mode !== "build") return { kind: "ok" };
      if (scheduler.position(threadId) !== null) {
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
          await configure(tx, target.id, {
            extensions: null,
            cwd: null,
            maxTurns: DISCUSS_TURNS_AFTER_BUILD,
          });
        },
      };
    },
    async start() {
      await scheduler.load();
      await scheduler.pump();
    },
    runEnded(threadId) {
      scheduler.release(threadId);
    },
    queuePosition: (threadId) => scheduler.position(threadId),
    failure: (threadId) => failures.get(threadId) ?? null,
    stop() {
      unsubscribe();
    },
  };
}

/** The discuss turn cap a build thread goes back to (spec §6.9; `DISCUSS_MAX_TURNS`). */
const DISCUSS_TURNS_AFTER_BUILD = 30;
