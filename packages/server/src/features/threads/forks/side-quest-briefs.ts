/**
 * Side-quest briefs (spec W4.2–3, FR-19): the parent agent writes a new side quest's brief in a
 * hidden fork of the parent, so the parent's own queue is never blocked.
 *
 * A side quest is created with `brief: null` and a `canopy.sideQuestBriefs` member (`branches.ts`).
 * Each step below is its own commit and safe to repeat, so {@link advance} can run again from any
 * point after a crash:
 *
 * 1. Writer: fork the parent at its latest entry. The fork has no `canopy.threads` row, so it is no
 *    thread and the projection ignores it. Its `init` records `writerId` on the member, copies the
 *    parent's `pi.provider` `sessionId` (prompt cache, as forks do in `branches.ts`), and offers no
 *    tools (`modelTools: []`): the brief is one text answer, and a hidden fork must not ask the
 *    user or edit files.
 * 2. Input: submit {@link sideQuestBriefPrompt} with request id `canopy-brief:<questId>`, unless
 *    the writer already has that request (`Tx.submissionByRequest`).
 * 3. Store: once that input settles, write its answer text as the row's `brief` (or
 *    {@link fallbackBrief} when the turn failed or answered with no text) and retire the member.
 *
 * Triggers: a new member (commit observer), the writer's input settling (`submission` change), and
 * at boot every side quest without a brief.
 */
import type { Context } from "@earendil-works/chord/context";
import {
  AssistantEntry,
  type ConversationId,
  configure,
  type Harness,
  ProviderDoc,
  type SubmissionRecord,
  type Tx,
} from "@earendil-works/pi-durable";
import type { Logger } from "pino";
import type { ThreadProjection } from "../views/projection";
import { type SideQuestBriefDoc, SideQuestBriefs, ThreadDocs } from "../thread-docs";

/** First line of the input that asks the parent agent for a side quest's brief (W4.2). */
export const SIDE_QUEST_BRIEF_HEADER = "[Write side-quest brief]";

export const SIDE_QUEST_BRIEF_REQUEST_PREFIX = "canopy-brief:";

/** The writer's request id for `questId`: one brief input per side quest. */
function briefRequestId(questId: string): string {
  return `${SIDE_QUEST_BRIEF_REQUEST_PREFIX}${questId}`;
}

/** The input the writer answers. The faux model (`app/faux-model.ts`) reads its `Side quest:` line. */
export function sideQuestBriefPrompt(input: {
  readonly title: string;
  readonly instruction: string | null;
}): string {
  return [
    SIDE_QUEST_BRIEF_HEADER,
    `Side quest: ${input.title}`,
    `Instruction: ${input.instruction ?? "none"}`,
    "",
    "The user is spinning off this side quest from the conversation above. It starts in a fresh " +
      "conversation that sees only its brief. Write that brief: the goal, the context from this " +
      "conversation it needs, and any constraints. Reply with the brief only, in a few short lines.",
  ].join("\n");
}

/** The brief when the writer failed or answered with no text: the user's own words. */
export function fallbackBrief(input: {
  readonly title: string;
  readonly instruction: string | null;
}): string {
  return input.instruction === null
    ? `Goal: ${input.title}.`
    : `Goal: ${input.title}. ${input.instruction}`;
}

/** Durable conversation ids are positive safe integers. */
function isConversationId(value: number | undefined): value is ConversationId {
  return value !== undefined && Number.isSafeInteger(value) && value > 0;
}

function answerText(entry: Parameters<typeof AssistantEntry.is>[0]): string {
  if (!AssistantEntry.is(entry)) return "";
  const message = entry.model?.[0];
  if (message === undefined || message.role !== "assistant") return "";
  return message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("")
    .trim();
}

/** Store the brief once the writer's input settled; `false` while it has not. */
async function storeInTx(
  tx: Tx,
  input: {
    readonly questId: string;
    readonly pending: SideQuestBriefDoc;
    readonly writerId: ConversationId;
    readonly known: (id: string) => ReturnType<ThreadProjection["thread"]>;
  },
): Promise<boolean> {
  const { questId, pending, writerId } = input;
  const submission: SubmissionRecord | undefined = await tx.submissionByRequest(
    writerId,
    briefRequestId(questId),
  );
  if (submission === undefined || submission.type !== "input") return false;
  if (submission.status === "queued" || submission.status === "placed") return false;
  const written = submission.status === "done" ? answerText(await tx.entry(submission.answer)) : "";
  const brief = written === "" ? fallbackBrief(pending) : written;
  const thread = input.known(questId);
  if (thread !== undefined) {
    const row = await tx.doc(ThreadDocs, questId, thread.doc);
    if (row.brief === null) row.brief = brief;
  }
  await tx.retireDoc(SideQuestBriefs, questId);
  return true;
}

export function watchSideQuestBriefs({
  harness,
  projection,
  log,
  context,
}: {
  harness: Harness;
  projection: ThreadProjection;
  log: Logger;
  context: Context;
}): { stop(): void } {
  /** One {@link advance} at a time per side quest. */
  const chains = new Map<string, Promise<void>>();
  let stopped = false;

  /** Fork the parent as the writer and record it; undefined when the parent is gone. */
  async function startWriter(
    questId: string,
    pending: SideQuestBriefDoc,
  ): Promise<ConversationId | undefined> {
    const parent = projection.thread(pending.parentId);
    if (parent === undefined) return undefined;
    const conversation = await harness.conversation(parent.conversationId, context);
    if (conversation === undefined) return undefined;
    const at = await harness.commit((tx) => tx.latestEntryId(parent.conversationId), context);
    if (at === undefined) return undefined;
    const provider = await harness.snapshot(ProviderDoc, parent.conversationId, context);
    const writer = await conversation.fork(
      at,
      {
        ownership: { kind: "ownerless" },
        init: async (tx, writerId) => {
          const member = await tx.doc(SideQuestBriefs, questId, pending);
          member.writerId = String(writerId);
          await configure(tx, writerId, { modelTools: [] });
          if (provider !== undefined) {
            const copy = await tx.doc(ProviderDoc, writerId);
            copy.sessionId = provider.sessionId;
          }
        },
      },
      context,
    );
    return writer.id;
  }

  /** No-writer fallback: store the user's words and retire the member in one commit. */
  async function storeFallback(questId: string, pending: SideQuestBriefDoc): Promise<void> {
    await harness.commit(async (tx) => {
      const thread = projection.thread(questId);
      if (thread !== undefined) {
        const row = await tx.doc(ThreadDocs, questId, thread.doc);
        if (row.brief === null) row.brief = fallbackBrief(pending);
      }
      await tx.retireDoc(SideQuestBriefs, questId);
    }, context);
  }

  async function step(questId: string): Promise<void> {
    if (stopped) return;
    await projection.ready();
    const pending = await harness.snapshot(SideQuestBriefs, questId, context);
    if (pending === undefined) return;
    const recorded = pending.writerId === null ? undefined : Number(pending.writerId);
    const writerId = isConversationId(recorded) ? recorded : await startWriter(questId, pending);
    if (writerId === undefined) {
      await storeFallback(questId, pending);
      return;
    }
    const writer = await harness.conversation(writerId, context);
    if (writer === undefined) {
      await storeFallback(questId, pending);
      return;
    }
    const requestId = briefRequestId(questId);
    await harness.commit(async (tx) => {
      if ((await tx.submissionByRequest(writerId, requestId)) !== undefined) return;
      await writer.submit(tx, { type: "input", content: sideQuestBriefPrompt(pending), requestId });
    }, context);
    await harness.commit(
      (tx) =>
        storeInTx(tx, {
          questId,
          pending,
          writerId,
          known: (id) => projection.thread(id),
        }),
      context,
    );
  }

  function advance(questId: string): void {
    const before = chains.get(questId) ?? Promise.resolve();
    const next = before
      .then(() => step(questId))
      .catch((err: unknown) => {
        log.error({ err, questId }, "could not advance a side-quest brief");
      });
    chains.set(questId, next);
    void next.then(() => {
      if (chains.get(questId) === next) chains.delete(questId);
    });
  }

  const kind = SideQuestBriefs.definition.kind;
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
          if (requestId === undefined || !requestId.startsWith(SIDE_QUEST_BRIEF_REQUEST_PREFIX))
            continue;
          if (status !== "done" && status !== "unanswered") continue;
          advance(requestId.slice(SIDE_QUEST_BRIEF_REQUEST_PREFIX.length));
        }
      }
    },
    end: (end) => {
      if (end.kind === "listener_error") {
        log.error({ err: end.error }, "side-quest brief commit observer ended");
      }
    },
  });

  void (async () => {
    await projection.ready();
    for (const thread of projection.threads()) {
      if (thread.doc.kind !== "side_quest" || thread.doc.brief !== null) continue;
      if (thread.doc.deletedAt !== undefined) continue;
      advance(thread.id);
    }
  })().catch((err: unknown) => log.error({ err }, "side-quest briefs could not boot"));

  return {
    stop() {
      stopped = true;
      observation.detach();
    },
  };
}
