/**
 * Question routing in a HEAD-led feature (thread-structure FR-E1, FR-E3).
 *
 * - A node's `ask_user` with `for: "parent"` posts the question on its parent as a user message,
 *   which runs the parent's turn. The node shows Needs you as for any question, so you can still
 *   answer it yourself. `for: "user"` (the default) wakes no one.
 * - The parent replies with `answer_child`, which places the answer on the node as its next user
 *   message: that clears the node's Needs you and runs its turn.
 * - A parent that cannot answer asks its own parent the same way; the HEAD asks you. That pass-up
 *   chain is in the instructions (`canopy-context.ts`), not here.
 *
 * Both writes use request ids derived from the tool call, so a replayed call posts nothing twice.
 */
import { type TakeDigest, withDigest } from "@/features/journal/digest";
import type { Context } from "@earendil-works/chord/context";
import type { SubmissionDraft, ToolExecutionApi } from "@earendil-works/pi-durable";
import type { AskUserArgs } from "@pi-canopy/shared/threads/ask-user";
import { isHeadLed } from "@pi-canopy/shared/threads/thread-fields";
import {
  CHILD_QUESTION_ENTRY_KIND,
  PARENT_ANSWER_ENTRY_KIND,
  type PulledSummaryEntryData,
} from "@pi-canopy/shared/threads/transcript-entries";
import type { ProjectedThread, ThreadProjection } from "../views/projection";

/** Request-id prefix of a child's question reaching its parent (tree metrics read it). */
export const CHILD_QUESTION_REQUEST_PREFIX = "child-question:";

/** Request-id prefix of a parent's answer reaching the child (tree metrics read it). */
export const PARENT_ANSWER_REQUEST_PREFIX = "parent-answer:";

type ToolApi = Pick<ToolExecutionApi, "commit" | "conversation">;

/** Posts a `for: "parent"` question on the asking node's parent; does nothing otherwise. */
export type QuestionRoute = (input: {
  readonly threadId: string;
  readonly asked: AskUserArgs;
  readonly callId: string;
  readonly api: ToolApi;
}) => Promise<void>;

export type AnswerChildHandler = (input: {
  readonly threadId: string;
  readonly childId: string;
  readonly answer: string;
  readonly callId: string;
  readonly api: ToolApi;
}) => Promise<{ readonly ok: true } | { readonly ok: false; readonly message: string }>;

/** The question as one text: a free-text question, or each structured question with its options. */
export function questionText(asked: AskUserArgs): string {
  if ("question" in asked) return asked.question;
  return asked.questions
    .map((each) => `${each.question} Options: ${each.options.map((o) => o.label).join(" / ")}.`)
    .join("\n");
}

function live(thread: ProjectedThread | undefined): ProjectedThread | undefined {
  return thread === undefined || thread.doc.deletedAt !== undefined ? undefined : thread;
}

export function createEscalation({
  projection,
  context,
  digest,
}: {
  projection: Pick<ThreadProjection, "thread" | "status">;
  context: Context;
  /** Tree workflow C3: the child's journal digest, at the tail of the answer. Absent: none. */
  digest?: TakeDigest;
}): { routeQuestion: QuestionRoute; answerChild: AnswerChildHandler } {
  /** The node's parent when the node sits below a HEAD-led feature root. */
  function headLedParent(node: ProjectedThread): ProjectedThread | undefined {
    if (node.doc.kind === "head" || node.doc.parentId === null) return undefined;
    const root = projection.thread(node.doc.rootId);
    if (root === undefined || !isHeadLed(root.doc)) return undefined;
    return live(projection.thread(node.doc.parentId));
  }

  return {
    async routeQuestion({ threadId, asked, callId, api }) {
      if (asked.for !== "parent") return;
      const node = live(projection.thread(threadId));
      const parent = node === undefined ? undefined : headLedParent(node);
      if (node === undefined || parent === undefined) return;
      const conversation = await api.conversation(parent.conversationId, context);
      if (conversation === undefined) return;
      const question = questionText(asked);
      const content =
        `[Question from your child "${node.doc.title}" (${node.id})]\n\n${question}\n\n` +
        `Answer it with answer_child({ threadId: "${node.id}", answer }). If the handoff doc ` +
        "does not cover it, ask your own parent first.";
      await api.commit(async (tx) => {
        await conversation.submit(tx, {
          type: "input",
          content,
          requestId: `${CHILD_QUESTION_REQUEST_PREFIX}${node.id}:${callId}`,
          entry: {
            kind: CHILD_QUESTION_ENTRY_KIND,
            data: {
              fromThreadId: node.id,
              title: node.doc.title,
              summary: question,
            } satisfies PulledSummaryEntryData,
          },
        } satisfies SubmissionDraft);
      }, context);
    },

    async answerChild({ threadId, childId, answer, callId, api }) {
      const parent = live(projection.thread(threadId));
      const child = live(projection.thread(childId));
      if (parent === undefined || child === undefined || child.doc.parentId !== parent.id) {
        return { ok: false, message: `${childId} is not one of your children.` };
      }
      const status = projection.status(childId);
      if (status?.kind !== "needs_you" || status.cause !== "ask_user") {
        return { ok: false, message: `"${child.doc.title}" is not waiting on a question.` };
      }
      const conversation = await api.conversation(child.conversationId, context);
      if (conversation === undefined) return { ok: false, message: "No such thread" };
      const text = (await digest?.(childId)) ?? "";
      await api.commit(async (tx) => {
        await conversation.submit(tx, {
          type: "input",
          content: withDigest(`[Answer from your parent "${parent.doc.title}"]\n\n${answer}`, text),
          requestId: `${PARENT_ANSWER_REQUEST_PREFIX}${childId}:${callId}`,
          entry: {
            kind: PARENT_ANSWER_ENTRY_KIND,
            data: {
              fromThreadId: parent.id,
              title: parent.doc.title,
              summary: answer,
            } satisfies PulledSummaryEntryData,
          },
        } satisfies SubmissionDraft);
      }, context);
      return { ok: true };
    },
  };
}
