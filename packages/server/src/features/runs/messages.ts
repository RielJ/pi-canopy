/**
 * Sending, aborting, and the first message of a new root (spec §5.4, FR-20, FR-22).
 *
 * - Send: `Conversation.submit({ type: "input", requestId })` (pi-durable `dist/harness/types.d.ts:31-33`
 *   `SubmissionDraft.requestId`, `:854-880` `submit`). A retried submission with the same
 *   `requestId` returns the existing one (pi-durable README "A retried submission with the same
 *   `requestId` returns the existing submission"), so a retried request adds nothing. `submit`
 *   resolves on durable admission, not when the run ends. Discuss runs are not queued by
 *   pi-canopy (FR-20); input to a busy conversation waits in its own `pi.inbox` as a follow-up.
 * - Busy (FR-22a): `whenBusy` `steer` and `followUp` pass through to the submit draft's `whenBusy`
 *   (`dist/harness/types.d.ts:43`): a steer joins the run after its current tool round, a follow-up
 *   starts the next run. `interrupt` aborts first, then submits as a follow-up under the same
 *   `requestId`. The abort is skipped when that `requestId` was already admitted
 *   (`Tx.submissionByRequest`, `dist/types.d.ts:959`), so a retried interrupt neither aborts the
 *   run it started nor sends twice. An idle conversation starts a run whatever `whenBusy` says. The
 *   HTTP route reads an absent `whenBusy` as `steer`; internal callers that pass none (the
 *   side-quest brief, Improve's first message) keep Durable's default, a follow-up.
 * - Abort: `Conversation.abort()` (`dist/harness/types.d.ts:917-921`) withdraws queued inputs,
 *   aborts the run, and resolves once the conversation is idle.
 * - First message: `POST /roots` stores it in `PendingFirstMessages`. It is admitted and the member
 *   retired in one commit (`submit(tx, draft)`, `dist/harness/types.d.ts:881-891`), so a crash
 *   either sends it or leaves it pending for the next boot, and its `requestId` keeps a retry from
 *   sending it twice.
 * - A send to a DRAFT branch activates it in the submitting commit (W5.1, `activation.ts`).
 * - Threads made before this feature existed have no `maxTurns` (`conversationCreated` never ran
 *   for them); before a send it gets `threadDefaults`.
 * - Run settings (W10.3): the thread's effective model, thinking level and extra instructions
 *   (thread override, else its HEAD's, else global) are written into its `pi.agent` in the
 *   submitting commit, only the fields that differ. A root override therefore reaches every thread
 *   in the root at its next send. The agent renders `instructions` as its last system section.
 * - Picked skills (loop factory FR-S5, FR-S7): with `skillsAtSend` wired, the thread's first user
 *   turn (a send or its pending first message) starts with its `runFirst` skill blocks, once, and a
 *   picked skill gone from disk gets one `skill_missing` notice (`skills/send-skills.ts`).
 */
import type { Context } from "@earendil-works/chord/context";
import type { ImageContent, Models, TextContent } from "@earendil-works/pi-ai";
import {
  type AgentChange,
  AgentDoc,
  type Conversation,
  configure,
  ConversationBusy,
  type Harness,
  type Tx,
  type UserInput,
} from "@earendil-works/pi-durable";
import { fitImages } from "@earendil-works/pi-durable/images/fit";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { imageLimits, type ImageProcessor } from "@earendil-works/pi-durable/tools";
import type { WhenBusy } from "@pi-canopy/shared/api/endpoints";
import type { ImageAttachment } from "@pi-canopy/shared/api/image-attachment";
import type { RunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import type { Logger } from "pino";
import {
  applyRunFirst,
  noticeMissingSkills,
  NO_SEND_SKILLS,
  type SendSkills,
  type SkillsAtSend,
} from "@/features/skills/send-skills";
import { PendingFirstMessages } from "@/features/threads/thread-docs";
import type { ProjectedThread, ThreadProjection } from "@/features/threads/views/projection";
import { activateInTx, closedBlocker, type SendBlocker, sendBlocker } from "./activation";

export type SendInput = {
  readonly requestId: string;
  readonly text: string;
  readonly images?: readonly ImageAttachment[];
  /** W5.2: start a draft whose dependencies are not Done. */
  readonly startAnyway?: boolean;
  /** FR-22a: what a send to a busy conversation does. Absent: Durable's default, a follow-up. */
  readonly whenBusy?: WhenBusy;
};

export type SendResult =
  | { readonly kind: "accepted" }
  | { readonly kind: "not_found" }
  | SendBlocker;

export type MessageService = {
  /** `within` runs in the submitting commit, before the submit (a build thread's discuss settings). */
  send(
    threadId: string,
    input: SendInput,
    within?: (tx: Tx, conversation: Conversation) => Promise<void>,
  ): Promise<SendResult>;
  /** The user content of `input` for `conversation`: text, then images fitted to its model. */
  content(conversation: Conversation, input: SendInput): Promise<UserInput>;
  /**
   * What brings the thread's `pi.agent` to its effective run settings and fills in `threadDefaults`
   * it lacks; `undefined` when nothing differs. Apply it in the submitting commit.
   */
  agentChange(threadId: string, conversation: Conversation): Promise<AgentChange | undefined>;
  abort(threadId: string): Promise<SendResult>;
  /**
   * Run a failed turn again (§Error handling): `submit({ type: "continue", requestId })`, so the model
   * answers the context the failed run left (pi-durable `dist/harness/types.d.ts:65-77`). Conflict
   * when the thread's run has not failed or the conversation is busy (`ConversationBusy`). A retried
   * `requestId` that was already admitted is accepted and adds nothing.
   */
  retry(
    threadId: string,
    requestId: string,
    within?: (tx: Tx, conversation: Conversation) => Promise<void>,
  ): Promise<SendResult>;
  /** Send and retire the thread's pending first message, if it has one. Idempotent. */
  sendPendingFirstMessage(threadId: string): Promise<void>;
};

export function createMessageService({
  harness,
  projection,
  models,
  log,
  context,
  threadDefaults,
  settings,
  skillsAtSend,
}: {
  harness: Harness;
  projection: ThreadProjection;
  models: Models;
  log: Logger;
  context: Context;
  /** What `conversationCreated` sets on a new thread. */
  threadDefaults: () => AgentChange;
  /** A thread's effective run settings (W10.3); undefined for an unknown thread. */
  settings: (threadId: string) => RunSettingsView | undefined;
  /**
   * FR-S5, FR-S7: the thread's picked skills at send (`SkillsParticipant.skillsAtSend`). Required
   * so a caller states it; `undefined`: no prefix and no notices.
   */
  skillsAtSend: SkillsAtSend | undefined;
}): MessageService {
  let images: Promise<ImageProcessor> | undefined;

  /** FR-S7: one notice for picks newly gone from disk, committed before the send's commit. */
  async function noticeMissing(
    threadId: string,
    conversation: Conversation,
    skills: SendSkills,
  ): Promise<void> {
    if (skills.missing.length === 0) return;
    const { missing } = skills;
    await harness.commit(
      (tx) => noticeMissingSkills({ tx, conversation, threadId, missing }),
      context,
    );
  }

  /**
   * `thread`'s picked skills and the `/skill:` names in `text` (F26), read now; the prefix is
   * applied by `applyRunFirst` in the send. With no picks and no refs the feature returns
   * `NO_SEND_SKILLS` itself.
   */
  async function skillsOf(thread: ProjectedThread, text: string): Promise<SendSkills> {
    if (skillsAtSend === undefined) return NO_SEND_SKILLS;
    const root =
      thread.doc.rootId === thread.id ? thread.doc : projection.thread(thread.doc.rootId)?.doc;
    if (root === undefined) return NO_SEND_SKILLS;
    return skillsAtSend({ threadId: thread.id, thread: thread.doc, root, text });
  }

  type Target =
    | {
        readonly kind: "ok";
        readonly thread: ProjectedThread;
        readonly conversation: Conversation;
      }
    | Exclude<SendResult, { kind: "accepted" }>;

  async function target(threadId: string, startAnyway: boolean): Promise<Target> {
    await projection.ready();
    const thread = projection.thread(threadId);
    if (thread === undefined || thread.doc.deletedAt !== undefined) return { kind: "not_found" };
    const blocker = sendBlocker(projection, thread, startAnyway);
    if (blocker !== null) return blocker;
    const conversation = await harness.conversation(thread.conversationId, context);
    return conversation === undefined
      ? { kind: "not_found" }
      : { kind: "ok", thread, conversation };
  }

  async function agentChange(
    threadId: string,
    conversation: Conversation,
  ): Promise<AgentChange | undefined> {
    const stored = (await harness.snapshot(AgentDoc, conversation.id, context)) ?? {};
    const defaults = threadDefaults();
    const effective = settings(threadId);
    const change: {
      model?: AgentChange["model"];
      thinkingLevel?: AgentChange["thinkingLevel"];
      instructions?: AgentChange["instructions"];
      maxTurns?: AgentChange["maxTurns"];
    } = {};
    // No model anywhere in the chain (no global default): the agent keeps the one it has.
    const model =
      effective?.model == null
        ? defaults.model
        : { provider: effective.model.provider, modelId: effective.model.id };
    if (
      model != null &&
      (stored.model?.provider !== model.provider || stored.model.modelId !== model.modelId)
    ) {
      change.model = model;
    }
    if (effective !== undefined) {
      const thinkingLevel = effective.thinkingLevel ?? undefined;
      if (stored.thinkingLevel !== thinkingLevel) change.thinkingLevel = thinkingLevel ?? null;
      const instructions = effective.extraInstructions ?? undefined;
      if (stored.instructions !== instructions) change.instructions = instructions ?? null;
    }
    // Tree-roles FR-DE3: a node with an edit worktree has no turn cap.
    const edits = projection.thread(threadId)?.doc.discussEdit !== undefined;
    if (stored.maxTurns === undefined && defaults.maxTurns != null && !edits) {
      change.maxTurns = defaults.maxTurns;
    }
    return Object.keys(change).length === 0 ? undefined : change;
  }

  async function submitWithSettings(
    threadId: string,
    conversation: Conversation,
    submit: (tx: Tx) => Promise<void>,
  ): Promise<void> {
    const change = await agentChange(threadId, conversation);
    await harness.commit(async (tx) => {
      if (change !== undefined) await configure(tx, conversation.id, change);
      await submit(tx);
    }, context);
  }

  /** The user content: text, then images fitted to the thread model's limits. */
  async function content(conversation: Conversation, input: SendInput): Promise<UserInput> {
    if (input.images === undefined || input.images.length === 0) return input.text;
    const parts: (TextContent | ImageContent)[] = [];
    if (input.text.length > 0) parts.push({ type: "text", text: input.text });
    for (const image of input.images) {
      parts.push({ type: "image", data: image.data, mimeType: image.mimeType });
    }
    const ref = (await conversation.agent(context)).model;
    const model = ref === undefined ? undefined : models.getModel(ref.provider, ref.modelId);
    images ??= createNodePhotonImages();
    const fitted = await fitImages(parts, imageLimits(model), await images);
    if (fitted.kind === "unchanged") return parts;
    const notes = fitted.notes.map((note): TextContent => ({ type: "text", text: note }));
    return [...fitted.content, ...notes];
  }

  async function sendPendingOnce(threadId: string): Promise<void> {
    const pending = await harness.snapshot(PendingFirstMessages, threadId, context);
    if (pending === undefined) return;
    const thread = projection.thread(threadId);
    // A closed tree keeps its first message pending; the boot scan after Reopen sends it.
    if (thread === undefined || closedBlocker(projection, thread) !== null) return;
    const conversation = await harness.conversation(thread.conversationId, context);
    if (conversation === undefined) return;
    const draft = await content(conversation, {
      requestId: pending.requestId,
      text: pending.text,
      ...(pending.images === undefined ? {} : { images: pending.images }),
    });
    const skills = await skillsOf(thread, pending.text);
    await noticeMissing(threadId, conversation, skills);
    await submitWithSettings(threadId, conversation, async (tx) => {
      const prefixed = await applyRunFirst({
        tx,
        threadId,
        prefix: skills.prefix,
        content: draft,
      });
      await conversation.submit(tx, {
        type: "input",
        content: prefixed,
        requestId: pending.requestId,
      });
      await tx.retireDoc(PendingFirstMessages, threadId);
    });
    log.info({ threadId }, "sent the first message");
  }

  // One first-message send per thread at a time: a boot scan and a projection upsert can race.
  const inFlight = new Map<string, Promise<void>>();

  return {
    content,
    agentChange,
    async send(threadId, input, within) {
      const found = await target(threadId, input.startAnyway === true);
      if (found.kind !== "ok") return found;
      const { conversation } = found;
      const draft = await content(conversation, input);
      if (input.whenBusy === "interrupt") {
        const seen = await harness.commit(
          (tx) => tx.submissionByRequest(conversation.id, input.requestId),
          context,
        );
        if (seen === undefined) await conversation.abort(context);
      }
      const whenBusy = input.whenBusy === "interrupt" ? "followUp" : input.whenBusy;
      const skills = await skillsOf(found.thread, input.text);
      await noticeMissing(threadId, conversation, skills);
      await submitWithSettings(threadId, conversation, async (tx) => {
        await activateInTx(tx, found.thread);
        await within?.(tx, conversation);
        const prefixed = await applyRunFirst({
          tx,
          threadId,
          prefix: skills.prefix,
          content: draft,
        });
        await conversation.submit(tx, {
          type: "input",
          content: prefixed,
          requestId: input.requestId,
          ...(whenBusy === undefined ? {} : { whenBusy }),
        });
      });
      return { kind: "accepted" };
    },
    async abort(threadId) {
      await projection.ready();
      const thread = projection.thread(threadId);
      if (thread === undefined || thread.doc.deletedAt !== undefined) return { kind: "not_found" };
      const conversation = await harness.conversation(thread.conversationId, context);
      if (conversation === undefined) return { kind: "not_found" };
      await conversation.abort(context);
      return { kind: "accepted" };
    },
    async retry(threadId, requestId, within) {
      await projection.ready();
      const thread = projection.thread(threadId);
      if (thread === undefined || thread.doc.deletedAt !== undefined) return { kind: "not_found" };
      const closed = closedBlocker(projection, thread);
      if (closed !== null) return closed;
      const conversation = await harness.conversation(thread.conversationId, context);
      if (conversation === undefined) return { kind: "not_found" };
      const seen = await harness.commit(
        (tx) => tx.submissionByRequest(conversation.id, requestId),
        context,
      );
      if (seen !== undefined) return { kind: "accepted" };
      if (
        projection.status(threadId)?.kind !== "failed" ||
        projection.runtime(threadId).lastRunFailure === null
      ) {
        return { kind: "conflict", message: "This thread has no failed run to retry." };
      }
      try {
        await submitWithSettings(threadId, conversation, async (tx) => {
          await within?.(tx, conversation);
          await conversation.submit(tx, { type: "continue", requestId });
        });
      } catch (err) {
        if (err instanceof ConversationBusy) {
          return { kind: "conflict", message: "The thread is busy; retry when its run ends." };
        }
        throw err;
      }
      return { kind: "accepted" };
    },
    sendPendingFirstMessage(threadId) {
      const running = inFlight.get(threadId);
      if (running !== undefined) return running;
      const run = sendPendingOnce(threadId).finally(() => inFlight.delete(threadId));
      inFlight.set(threadId, run);
      return run;
    },
  };
}
