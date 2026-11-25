/**
 * Improve Start (loop factory FR-I1, FR-I2): the project's Improve root, made on the project's
 * first Start with the project path and base branch, then the project's Discuss driver (a side
 * quest of the root's HEAD) whose brief and first message are the whole text, then that message
 * through the runs send path. Each step is idempotent per `requestId`, and Starts run one at a
 * time, so two concurrent first Starts make one root.
 *
 * Tracker FR-I2: the driver takes a task in its creating commit: the request's `taskId`, or else
 * a `feature` task filed from the text (its title the text's first line until FR-R10 names it).
 */
import { createHash } from "node:crypto";
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type {
  NewThreadSettings,
  StartProjectImproveRequest,
} from "@pi-canopy/shared/api/endpoints";
import { type RequestId, RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import { applyRunSettingsPatch } from "@pi-canopy/shared/threads/run-settings";
import type { EnabledExtensions } from "@/features/feature-roots/launch/feature-launch";
import type { RunsFeature } from "@/features/runs/feature";
import type { BranchService } from "@/features/threads/forks/branches";
import { firstLineTitle } from "@/features/threads/first-line-title";
import { createRootService, type RootTasks } from "@/features/threads/roots";
import { BranchRequests, ThreadDocs } from "@/features/threads/thread-docs";
import type { NameThread } from "@/features/threads/title/thread-namer";
import type { ThreadProjection } from "@/features/threads/views/projection";

export const IMPROVE_ROOT_TITLE = "Improve";

type QuestResult = Awaited<ReturnType<BranchService["sideQuest"]>>;

export type StartResult =
  | {
      readonly kind: "started";
      readonly threadId: string;
      readonly rootId: string;
      /** False for a retried request: the quest existed already. */
      readonly created: boolean;
    }
  | { readonly kind: "repo_invalid"; readonly message: string }
  | { readonly kind: "not_found" | "conflict" | "bad_request" | "cycle"; readonly message: string }
  | { readonly kind: "waiting_on_sibling"; readonly message: string }
  /** FR-T3: another thread holds `taskId`; the message names it. */
  | { readonly kind: "task_taken"; readonly message: string };

/** The tasks feature as Start uses it (FR-I2). */
export type ImproveTasks = RootTasks & {
  createFromText(input: {
    requestId: string;
    projectId: string;
    text: string;
    kind: "feature";
  }): Promise<
    | { readonly kind: "ok"; readonly task: { readonly id: string } }
    | { readonly kind: "error"; readonly code: string; readonly message: string }
  >;
};

/** A project Start (FR-I1). */
export type StartInput = StartProjectImproveRequest & { readonly projectId: string };

export type ImproveStarter = (input: StartInput) => Promise<StartResult>;

/** Where a new Improve root points. */
export type ImproveTarget = { readonly repoPath: string; readonly baseBranch?: string };

/** A derived request id for a Start: within `RequestIdSchema`'s 200 characters for any input. */
function derivedRequestId(
  prefix: "improve-root" | "improve-task",
  requestId: RequestId,
  projectId: string,
): RequestId {
  const digest = createHash("sha256").update(`${projectId}\n${requestId}`).digest("hex");
  return RequestIdSchema.parse(`${prefix}:${digest}`);
}

/** A take refusal as a Start result: `task_taken` stays, Done or Dropped is a `conflict`. */
function refusal(failure: { readonly code: string; readonly message: string }): StartResult {
  if (failure.code === "task_taken") return { kind: "task_taken", message: failure.message };
  if (failure.code === "not_found") return { kind: "not_found", message: failure.message };
  return { kind: "conflict", message: failure.message };
}

/**
 * First line of `text` without its `/skill:` references, cut to {@link IMPROVE_TITLE_MAX}
 * characters (code points). A line that is only references keeps them.
 */

/** The project's live Improve root's id (FR-I1), or null before its first Start. */
function improveRootId(projection: ThreadProjection, projectId: string): string | null {
  const root = projection
    .threads()
    .find(
      (thread) =>
        thread.doc.kind === "head" &&
        thread.doc.system === "improve" &&
        thread.doc.deletedAt === undefined &&
        thread.doc.projectId === projectId,
    );
  return root?.id ?? null;
}

/** A driver (FR-I2) is a non-HEAD thread under a live project's Improve root. */
export function isDriver(projection: Pick<ThreadProjection, "thread">, threadId: string): boolean {
  const thread = projection.thread(threadId);
  if (thread === undefined || thread.doc.kind === "head") return false;
  const root = projection.thread(thread.doc.rootId);
  return root?.doc.system === "improve" && root.doc.projectId !== undefined;
}

/** The passive entry that gives a fresh Improve root an entry to branch from. */
export const IMPROVE_ANCHOR_KIND = "canopy.improve.anchor";

export function createImproveStarter({
  harness,
  projection,
  branches,
  send,
  target,
  enabledExtensions,
  nameThread,
  tasks,
  context,
}: {
  harness: Harness;
  projection: ThreadProjection;
  branches: BranchService;
  send: RunsFeature["send"];
  /** Where a new root for `projectId` points, or null when there is no such project. */
  target: (projectId: string) => Promise<ImproveTarget | null>;
  /**
   * The project's enabled extensions, fixed on each new driver (FR-E8). Absent: the extensions
   * feature stamps them when the driver's first run starts.
   */
  enabledExtensions?: EnabledExtensions | undefined;
  /** Starts a model-written title for each new driver (not awaited). Absent: the placeholder stays. */
  nameThread?: NameThread | undefined;
  /** Read per Start. Absent: the driver takes no task, and a `taskId` is `not_found`. */
  tasks?: () => ImproveTasks | undefined;
  context: Context;
}): ImproveStarter {
  const roots = createRootService({ harness, projection, context });

  async function rootFor(
    requestId: RequestId,
    projectId: string,
  ): Promise<StartResult | { readonly kind: "root"; readonly rootId: string }> {
    await projection.ready();
    const existing = improveRootId(projection, projectId);
    if (existing !== null) return { kind: "root", rootId: existing };
    const found = await target(projectId);
    if (found === null) return { kind: "not_found", message: `No project ${projectId}` };
    // Keyed by the Start's request id: a retry finds this root even if it was deleted since.
    const created = await roots.createRoot({
      requestId: derivedRequestId("improve-root", requestId, projectId),
      repoPath: found.repoPath,
      ...(found.baseBranch === undefined ? {} : { baseBranch: found.baseBranch }),
      projectId,
      title: IMPROVE_ROOT_TITLE,
      system: "improve",
    });
    switch (created.kind) {
      case "repo_invalid":
        return created;
      // The Improve root starts on no task, so it is never refused one.
      case "task_refused":
        return { kind: "conflict", message: created.message };
      default:
        return { kind: "root", rootId: created.rootId };
    }
  }

  /**
   * A fresh root has no entries, and a fork needs one to branch from. A passive write (`kind` and
   * `data` only) is appended at once, and the model never sees it (pi-durable 1.6.0
   * `harness/types.d.ts:861-866`). The root id keys the request, so it is written once.
   */
  async function ensureAnchor(rootId: string): Promise<void> {
    const thread = projection.thread(rootId);
    if (thread === undefined) return;
    const latest = await harness.commit((tx) => tx.latestEntryId(thread.conversationId), context);
    if (latest !== undefined) return;
    const conversation = await harness.conversation(thread.conversationId, context);
    if (conversation === undefined) return;
    const submission = await conversation.submit(
      {
        type: "write",
        requestId: `improve-anchor:${rootId}`,
        entry: { kind: IMPROVE_ANCHOR_KIND, data: { system: "improve" } },
      },
      context,
    );
    await submission.wait(context);
  }

  /**
   * The composer's picks on the driver's row, before its first send reads them. Applied once: a
   * retry whose first message was already submitted leaves the row alone, so a later settings
   * change is not undone.
   */
  async function applySettings(
    threadId: string,
    requestId: RequestId,
    settings: NewThreadSettings,
  ): Promise<void> {
    const thread = projection.thread(threadId);
    if (thread === undefined) return;
    await harness.commit(async (tx) => {
      const sent = await tx.submissionByRequest(thread.conversationId, requestId);
      if (sent !== undefined) return;
      // The row exists, so the seed is never used to create one.
      const doc = await tx.doc(ThreadDocs, threadId, thread.doc);
      doc.settings = applyRunSettingsPatch(doc.settings, settings);
    }, context);
  }

  /**
   * FR-I2: runs `create` so the new driver takes its task in the creating commit. A retry whose
   * driver exists already takes nothing again: `create` returns the existing quest.
   */
  async function questFor(
    input: StartInput,
    create: (task: Parameters<BranchService["sideQuest"]>[0]["task"]) => Promise<QuestResult>,
  ): Promise<QuestResult | StartResult> {
    const service = tasks?.();
    if (service === undefined) {
      return input.taskId === undefined
        ? create(undefined)
        : { kind: "not_found", message: "Tasks are not available" };
    }
    if ((await harness.snapshot(BranchRequests, input.requestId, context)) !== undefined) {
      return create(undefined);
    }
    let taskId = input.taskId;
    if (taskId === undefined) {
      const filed = await service.createFromText({
        requestId: derivedRequestId("improve-task", input.requestId, input.projectId),
        projectId: input.projectId,
        text: input.text,
        kind: "feature",
      });
      if (filed.kind === "error") return refusal(filed);
      taskId = filed.task.id;
    }
    const id = taskId;
    const taken = await service.takeOnCreate({
      taskId: id,
      projectId: input.projectId,
      create: (_task, take) => create({ taskId: id, take }),
    });
    return taken.kind === "ok" ? taken.result : refusal(taken);
  }

  async function startOnce(input: StartInput): Promise<StartResult> {
    const root = await rootFor(input.requestId, input.projectId);
    if (root.kind !== "root") return root;
    await ensureAnchor(root.rootId);
    const extensions =
      enabledExtensions === undefined ? undefined : await enabledExtensions(input.projectId);
    const quest = await questFor(input, (task) =>
      branches.sideQuest({
        parentId: root.rootId,
        requestId: input.requestId,
        title: firstLineTitle(input.text),
        brief: input.text,
        // FR-I2: a driver always starts in Discuss.
        mode: "discuss",
        // FR-E8: a driver picks no skills; its extension set is the project's, fixed now.
        skills: { picked: [], runFirst: [] },
        ...(extensions === undefined ? {} : { extensions }),
        ...(task === undefined ? {} : { task }),
      }),
    );
    if (quest.kind !== "created" && quest.kind !== "existing") return quest;
    if (input.settings !== undefined) {
      await applySettings(quest.threadId, input.requestId, input.settings);
    }
    const sent = await send(quest.threadId, {
      requestId: input.requestId,
      text: input.text,
      mode: "discuss",
      ...(input.images === undefined ? {} : { images: input.images }),
    });
    if (sent.kind === "not_found") return { kind: "not_found", message: "No such thread" };
    if (sent.kind !== "accepted") return sent;
    // After the settings: the title is written by the driver's own model. A retry names nothing.
    if (quest.kind === "created") nameThread?.({ threadId: quest.threadId, text: input.text });
    return {
      kind: "started",
      threadId: quest.threadId,
      rootId: root.rootId,
      created: quest.kind === "created",
    };
  }

  // One Start at a time: the root lookup and its creation must not interleave. This process is the
  // only writer of its harness.sqlite, so an in-process queue is enough.
  let queue: Promise<unknown> = Promise.resolve();
  return (input) => {
    const run = queue.then(() => startOnce(input));
    queue = run.catch(() => undefined);
    return run;
  };
}
