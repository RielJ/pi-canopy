/**
 * Split with AI (W10.4): `POST /threads/:id/split` acknowledges at once; a splitter in a hidden
 * fork of the parent proposes DRAFT branches into the parent's open fork group, in the background.
 *
 * - Accept: one commit makes sure the parent has an open group (an empty one anchored at the
 *   anchor when none is open, so the card can show "Splitting…" at once), sets the group's `split`
 *   to running, and records a `canopy.splitJobs` member keyed by `requestId`.
 * - Run ({@link watchSplits}): each step is its own commit and safe to repeat, like the side-quest
 *   brief writer. Fork the parent at the anchor as the writer (no `canopy.threads` row, so no
 *   thread), offer it only `split_threads`, submit {@link splitPrompt}, and once that input settles
 *   clear the group's `split` (drafts were created) or set it to failed with the reason.
 * - `split_threads` takes `propose_threads` arguments and creates the drafts for the writer's
 *   parent through `ProposeThreads`, with the request's `execution`, and its `mode` over each
 *   proposal's own when set, and only while the split still runs on its group.
 * - Cancel: Cancel fork on the group stops the split (`stopSplit` in `lifecycle/lifecycle.ts`): the job turns
 *   `cancelled`, its writer is aborted, and no draft or failure is left behind.
 */
import type { Context } from "@earendil-works/chord/context";
import {
  type ConversationId,
  configure,
  defineExtension,
  defineTool,
  type EntryId,
  type Extension,
  type Harness,
  ProviderDoc,
  type SubmissionRecord,
  type ToolRegistration,
  type Tx,
} from "@earendil-works/pi-durable";
import type { SplitRequest } from "@pi-canopy/shared/api/endpoints";
import { SplitThreadsArgsSchema } from "@pi-canopy/shared/threads/agent-tools";
import type { Logger } from "pino";
import { z } from "zod";
import { parseEntryId } from "./branches";
import { ensureOpenGroup } from "./fork-groups";
import type { ProjectedThread, ThreadProjection } from "../views/projection";
import type { ProposeThreads } from "./propose-threads";
import { ForksDocs, type SplitJobDoc, SplitJobs, SplitWriters } from "../thread-docs";

/** First line of the input that asks the splitter for proposals (W10.4). */
export const SPLIT_HEADER = "[Split into threads]";

/** The splitter's only tool: `propose_threads` arguments, created for the writer's parent. */
export const SPLIT_THREADS_TOOL_NAME = "split_threads";

/** The optional extension that holds `split_threads`; only splitter writers select it. */
export const SPLITTER_EXTENSION = "canopy-splitter";

export const SPLIT_REQUEST_PREFIX = "canopy-split:";

/** The writer's input request id for split request `requestId`. */
function splitInputRequestId(requestId: string): string {
  return `${SPLIT_REQUEST_PREFIX}${requestId}`;
}

/** The input the splitter answers. The faux model (`app/faux-model.ts`) reacts to its header. */
export function splitPrompt(hint: string | null): string {
  return [
    SPLIT_HEADER,
    `Hint: ${hint ?? "none"}`,
    "",
    `Split the work discussed above into threads the user can run on their own. Call ` +
      `${SPLIT_THREADS_TOOL_NAME} once with one entry per thread: a short title, a brief with the ` +
      "goal and the context it needs, its mode (discuss or build), and dependsOnTitles for a thread " +
      "that must wait for another. Then answer in one short line.",
  ].join("\n");
}

/** Why a settled splitter input failed, or null while it has not settled. */
function splitFailure(submission: SubmissionRecord | undefined, proposed: boolean): string | null {
  if (submission === undefined || submission.type !== "input") return null;
  switch (submission.status) {
    case "queued":
    case "placed":
      return null;
    case "done":
      return proposed ? "" : "The splitter answered without proposing any threads.";
    case "unanswered": {
      if (proposed) return "";
      const detail = typeof submission.detail === "string" ? `: ${submission.detail}` : "";
      return `The splitter's turn ended: ${submission.reason}${detail}`;
    }
    default: {
      const exhaustive: never = submission;
      return exhaustive;
    }
  }
}

/** End the job: clear the group's `split` on success, else store the failure on it. */
async function finishInTx(
  tx: Tx,
  input: {
    readonly requestId: string;
    readonly seed: SplitJobDoc;
    readonly parentConversationId: ConversationId | undefined;
    readonly error: string | null;
  },
): Promise<void> {
  const job = await tx.doc(SplitJobs, input.requestId, input.seed);
  if (job.state !== "running") return;
  job.state = input.error === null ? "done" : "failed";
  if (input.parentConversationId === undefined) return;
  const forks = await tx.doc(ForksDocs, input.parentConversationId);
  const group = forks.groups.find((g) => g.id === job.groupId);
  if (group?.split?.requestId !== input.requestId) return;
  if (input.error === null) delete group.split;
  else group.split = { state: "failed", requestId: input.requestId, error: input.error };
}

/** Durable conversation ids are positive safe integers. */
function isConversationId(value: number | undefined): value is ConversationId {
  return value !== undefined && Number.isSafeInteger(value) && value > 0;
}

export type SplitResult =
  | { readonly kind: "accepted" }
  /** A replay of an accepted `requestId`: nothing new starts. */
  | { readonly kind: "replayed" }
  | { readonly kind: "not_found"; readonly message: string }
  | { readonly kind: "bad_request"; readonly message: string }
  | { readonly kind: "conflict"; readonly message: string };

export type SplitService = {
  split(input: SplitRequest & { readonly threadId: string }): Promise<SplitResult>;
};

export function createSplitService({
  harness,
  projection,
  context,
  now = Date.now,
}: {
  harness: Harness;
  projection: ThreadProjection;
  context: Context;
  now?: () => number;
}): SplitService {
  /** The anchor: the given entry when it is in the thread's context, else the latest entry. */
  async function anchorOf(
    thread: ProjectedThread,
    anchorEntryId: string | undefined,
  ): Promise<EntryId | Exclude<SplitResult, { kind: "accepted" | "replayed" }>> {
    const conversation = await harness.conversation(thread.conversationId, context);
    if (conversation === undefined) return { kind: "not_found", message: "No such thread" };
    if (anchorEntryId === undefined) {
      const latest = await harness.commit((tx) => tx.latestEntryId(thread.conversationId), context);
      return latest ?? { kind: "conflict", message: "The thread has no entries to split yet" };
    }
    const anchor = parseEntryId(anchorEntryId);
    const visible =
      anchor !== undefined &&
      (await conversation.context(context, { at: anchor }).then(
        () => true,
        () => false,
      ));
    if (anchor === undefined || !visible) {
      return { kind: "bad_request", message: "anchorEntryId is not an entry of this thread" };
    }
    return anchor;
  }

  return {
    async split({ threadId, requestId, hint, anchorEntryId, execution, mode }) {
      await projection.ready();
      if ((await harness.snapshot(SplitJobs, requestId, context)) !== undefined) {
        return { kind: "replayed" };
      }
      const thread = projection.thread(threadId);
      if (thread === undefined || thread.doc.deletedAt !== undefined) {
        return { kind: "not_found", message: "No such thread" };
      }
      const anchor = await anchorOf(thread, anchorEntryId);
      if (typeof anchor !== "number") return anchor;
      return harness.commit(async (tx): Promise<SplitResult> => {
        const forks = await tx.doc(ForksDocs, thread.conversationId);
        const running = forks.groups.find((g) => g.state === "open")?.split;
        if (running?.state === "running") {
          // A replay that raced its own first request is still a replay.
          if (running.requestId === requestId) return { kind: "replayed" };
          // One splitter per thread: a second one would propose over the first one's drafts.
          return { kind: "conflict", message: "A split of this thread is already running" };
        }
        const group = ensureOpenGroup(forks, {
          parentId: thread.id,
          latestEntryId: String(anchor),
          now: now(),
        });
        // A Retry (new requestId) replaces a failed split's state on the same group.
        group.split = { state: "running", requestId };
        await tx.doc(SplitJobs, requestId, {
          parentId: thread.id,
          groupId: group.id,
          anchorEntryId: String(anchor),
          hint: hint ?? null,
          execution: execution ?? null,
          // The user chose it explicitly, so it beats the splitter's per-proposal mode.
          mode: mode ?? null,
          writerId: null,
          state: "running",
          proposed: false,
        });
        return { kind: "accepted" };
      }, context);
    },
  };
}

/** `split_threads`: `propose_threads` for the parent of the calling splitter writer. */
export function createSplitThreadsTool({
  propose,
  harness,
  context,
}: {
  propose: () => ProposeThreads;
  harness: () => Harness;
  context: Context;
}): ToolRegistration {
  const { $schema: _dropped, ...parameters } = z.toJSONSchema(SplitThreadsArgsSchema, {
    io: "input",
  });
  return defineTool({
    name: SPLIT_THREADS_TOOL_NAME,
    description:
      "Create the proposed threads as DRAFT branches of the conversation being split. Call it " +
      "once with every thread.",
    parameters,
    // `ProposeThreads` finds the branches a rerun already created by `api.taskId`.
    replay: "safe",
    execute: async (rawArgs, api) => {
      const fail = (text: string) => ({ output: [{ type: "text" as const, text }], isError: true });
      const args = SplitThreadsArgsSchema.safeParse(rawArgs);
      if (!args.success) return fail(z.prettifyError(args.error));
      const link = await harness().snapshot(SplitWriters, api.conversationId, context);
      const job =
        link === undefined || link.requestId === ""
          ? undefined
          : await harness().snapshot(SplitJobs, link.requestId, context);
      if (link === undefined || job === undefined || job.state !== "running") {
        return fail(`${SPLIT_THREADS_TOOL_NAME} works only in a running split`);
      }
      const outcome = await propose()({
        callerId: job.parentId,
        taskId: String(api.taskId),
        threads: args.data.threads,
        ...(job.execution === null ? {} : { execution: job.execution }),
        ...(job.mode === null ? {} : { mode: job.mode }),
        split: { groupId: job.groupId, requestId: link.requestId },
      });
      if (!outcome.ok) return fail(outcome.message);
      await harness().commit(async (tx) => {
        const draft = await tx.doc(SplitJobs, link.requestId, job);
        draft.proposed = true;
      }, context);
      const lines = outcome.result.threads.map((t) => `- ${t.threadId}: ${t.title}`);
      return {
        output: [{ type: "text", text: ["Created DRAFT threads:", ...lines].join("\n") }],
        details: outcome.result,
      };
    },
  });
}

/** The optional extension with `split_threads` (`HarnessContribution.optionalExtensions`). */
export function createSplitterExtension(tool: ToolRegistration): Extension {
  return defineExtension({ name: SPLITTER_EXTENSION, tools: [tool] });
}

/**
 * Runs accepted splits. Triggers: a `canopy.splitJobs` change, the writer's input settling, and at
 * boot every running job (a split interrupted by a restart resumes).
 */
export function watchSplits({
  harness,
  projection,
  extension,
  tool,
  splitterModel,
  log,
  context,
}: {
  harness: Harness;
  projection: ThreadProjection;
  extension: Extension;
  tool: ToolRegistration;
  /** `config.json` `splitterModel`; undefined keeps the parent's model. */
  splitterModel: { readonly provider: string; readonly id: string } | undefined;
  log: Logger;
  context: Context;
}): { stop(): void } {
  const chains = new Map<string, Promise<void>>();
  let stopped = false;

  /** Fork the parent at the anchor as the writer and record it; undefined when it cannot. */
  async function startWriter(
    requestId: string,
    job: SplitJobDoc,
    parent: ProjectedThread,
  ): Promise<ConversationId | undefined> {
    const conversation = await harness.conversation(parent.conversationId, context);
    const at = parseEntryId(job.anchorEntryId);
    if (conversation === undefined || at === undefined) return undefined;
    const provider = await harness.snapshot(ProviderDoc, parent.conversationId, context);
    const writer = await conversation.fork(
      at,
      {
        ownership: { kind: "ownerless" },
        init: async (tx, writerId) => {
          const draft = await tx.doc(SplitJobs, requestId, job);
          draft.writerId = String(writerId);
          const link = await tx.doc(SplitWriters, writerId);
          link.requestId = requestId;
          await configure(tx, writerId, {
            extensions: { add: [extension] },
            modelTools: [tool],
            ...(splitterModel === undefined
              ? {}
              : { model: { provider: splitterModel.provider, modelId: splitterModel.id } }),
          });
          // The prompt cache only helps on the parent's own model.
          if (provider !== undefined && splitterModel === undefined) {
            const copy = await tx.doc(ProviderDoc, writerId);
            copy.sessionId = provider.sessionId;
          }
        },
      },
      context,
    );
    return writer.id;
  }

  async function fail(requestId: string, job: SplitJobDoc, error: string): Promise<void> {
    const parent = projection.thread(job.parentId);
    await harness.commit(
      (tx) =>
        finishInTx(tx, {
          requestId,
          seed: job,
          parentConversationId: parent?.conversationId,
          error,
        }),
      context,
    );
  }

  async function step(requestId: string): Promise<void> {
    if (stopped) return;
    await projection.ready();
    const job = await harness.snapshot(SplitJobs, requestId, context);
    if (job === undefined || job.state !== "running") return;
    const parent = projection.thread(job.parentId);
    if (parent === undefined || parent.doc.deletedAt !== undefined) {
      await fail(requestId, job, "The thread is gone.");
      return;
    }
    const recorded = job.writerId === null ? undefined : Number(job.writerId);
    const writerId = isConversationId(recorded)
      ? recorded
      : await startWriter(requestId, job, parent);
    const writer =
      writerId === undefined ? undefined : await harness.conversation(writerId, context);
    if (writerId === undefined || writer === undefined) {
      await fail(requestId, job, "The splitter could not start.");
      return;
    }
    const inputId = splitInputRequestId(requestId);
    await harness.commit(async (tx) => {
      if ((await tx.submissionByRequest(writerId, inputId)) !== undefined) return;
      await writer.submit(tx, {
        type: "input",
        content: splitPrompt(job.hint),
        requestId: inputId,
      });
    }, context);
    await harness.commit(async (tx) => {
      const current = await tx.doc(SplitJobs, requestId, job);
      const failure = splitFailure(
        await tx.submissionByRequest(writerId, inputId),
        current.proposed,
      );
      if (failure === null) return;
      await finishInTx(tx, {
        requestId,
        seed: job,
        parentConversationId: parent.conversationId,
        error: failure === "" ? null : failure,
      });
    }, context);
  }

  function advance(requestId: string): void {
    const before = chains.get(requestId) ?? Promise.resolve();
    const next = before
      .then(() => step(requestId))
      .catch((err: unknown) => {
        log.error({ err, requestId }, "could not advance a split");
      });
    chains.set(requestId, next);
    void next.then(() => {
      if (chains.get(requestId) === next) chains.delete(requestId);
    });
  }

  const kind = SplitJobs.definition.kind;
  const observation = harness.observeCommits({
    advance: (publication) => {
      for (const change of publication.changes) {
        if (
          change.type === "document" &&
          change.kind === "change" &&
          change.record.kind === kind &&
          change.record.key !== undefined
        ) {
          advance(change.record.key);
        } else if (change.type === "submission") {
          const { requestId, status } = change.value;
          if (requestId === undefined || !requestId.startsWith(SPLIT_REQUEST_PREFIX)) continue;
          if (status !== "done" && status !== "unanswered") continue;
          advance(requestId.slice(SPLIT_REQUEST_PREFIX.length));
        }
      }
    },
    end: (end) => {
      if (end.kind === "listener_error")
        log.error({ err: end.error }, "split commit observer ended");
    },
  });

  void (async () => {
    await projection.ready();
    for (const thread of projection.threads()) {
      for (const group of projection.forkGroups(thread.id)) {
        if (group.split?.state === "running") advance(group.split.requestId);
      }
    }
  })().catch((err: unknown) => log.error({ err }, "splits could not boot"));

  return {
    stop() {
      stopped = true;
      observation.detach();
    },
  };
}
