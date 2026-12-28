/**
 * `list_questions`: what the nodes of the caller's tree asked, whoever answers it. A question to the
 * user reaches no other node, so without this a lead cannot see what its child waits for.
 */
import type { AnswerableCard } from "@pi-canopy/shared/cards/cards";
import type { ThreadId } from "@pi-canopy/shared/keys";
import { z } from "zod";
import { answerText } from "../cards/answer-card";
import type { CardStore, StoredCard } from "../cards/card-store";
import { nodeByRef, nodeLabel } from "../messages/node-texts";
import type { ThreadRecords } from "../records/thread-records";
import { defineNodeTool, type NodeTool, toolError, toolText } from "../tools/define-tool";
import type { AskStore, StoredAsk } from "./ask-store";

/** The most questions one call answers with; the newest win. */
export const MAX_QUESTIONS = 20;

const HIDDEN = "(Answered. The answer can be a secret, so it is not shown.)";

type Question = {
  readonly threadId: ThreadId;
  /** Who answers; null for the user. */
  readonly to: ThreadId | null;
  readonly about: string;
  readonly text: string;
  readonly createdAt: number;
  /** Undefined while it is open. */
  readonly answer: string | undefined;
};

/** What the card asks, with the choices the user gets. */
function cardText(card: AnswerableCard): string {
  switch (card.kind) {
    case "approval":
      return `Allow \`${card.tool}\`? ${card.reason}\n${card.detail}`;
    case "build": {
      const agents = card.split?.agents.map(({ title }) => `- ${title}`) ?? [];
      return [`Where may it build? ${card.reason}`, ...agents].join("\n");
    }
    case "prompt": {
      const { prompt } = card;
      if (prompt.kind === "confirm") return `${prompt.title}\n${prompt.message}`;
      if (prompt.kind !== "select") return prompt.title;
      const options = prompt.options.map(({ label, description }) =>
        description === undefined ? `- ${label}` : `- ${label}: ${description}`,
      );
      return [prompt.title, "", "Options:", ...options].join("\n");
    }
    default: {
      const _exhaustive: never = card;
      return _exhaustive;
    }
  }
}

function ofCard({ threadId, card, purpose, createdAt, state }: StoredCard): Question[] {
  if (state.kind === "withdrawn") return [];
  // A harness's own text dialog can ask for a password.
  const isPrivate =
    purpose.kind === "harnessAsk" && state.kind === "answered" && state.answer.kind === "text";
  const answer =
    state.kind === "open" ? undefined : isPrivate ? HIDDEN : answerText(card, state.answer);
  const about = card.kind === "prompt" ? "question" : card.kind;
  return [{ threadId, to: null, about, text: cardText(card), createdAt, answer }];
}

function ofAsk({ threadId, to, kind, question, createdAt, state }: StoredAsk): Question[] {
  if (state.kind === "withdrawn") return [];
  const answer = state.kind === "open" ? undefined : kind === "secret" ? HIDDEN : state.answer;
  return [{ threadId, to, about: kind, text: question, createdAt, answer }];
}

export function createListQuestionsTool({
  records,
  cards,
  asks,
}: {
  records: Pick<ThreadRecords, "getThread" | "listThreads">;
  cards: Pick<CardStore, "list">;
  asks: Pick<AskStore, "list">;
}): NodeTool {
  const nameOf = (id: ThreadId): string => {
    const thread = records.getThread(id);
    return thread === undefined ? "a deleted node" : nodeLabel(thread);
  };
  const show = ({ threadId, to, about, text, answer }: Question): string => {
    const who = to === null ? "the user" : nameOf(to);
    const head = `${nameOf(threadId)} ${answer === undefined ? "asks" : "asked"} ${who} (${about})`;
    return answer === undefined
      ? `## ${head}, open\n\n${text}`
      : `## ${head}, answered\n\n${text}\n\nAnswer: ${answer}`;
  };
  return defineNodeTool({
    name: "list_questions",
    description:
      "Show the open questions and approvals of the nodes in this tree, oldest first, with who " +
      "answers each, also those that went to the user. You only read them here: the user still " +
      "answers what went to the user.",
    args: z.strictObject({
      node: z.string().trim().min(1).optional().describe("Only this node's, by number (#3)."),
      answered: z.boolean().optional().describe("true: also the answered ones, with the answer."),
    }),
    execute({ node, answered = false }, { threadId }) {
      const me = records.getThread(threadId);
      if (me === undefined) return toolError("This node has no record.");
      const { treeId } = me;
      const only =
        node === undefined
          ? undefined
          : nodeByRef(records.listThreads({ treeId, archived: true }), node);
      if (node !== undefined && only === undefined) {
        return toolError(`No node in this tree is "${node}". Use its number, such as #3.`);
      }
      const scope = only === undefined ? { treeId } : { threadId: only.id };
      const found = [...cards.list(scope).flatMap(ofCard), ...asks.list(scope).flatMap(ofAsk)]
        .filter((question) => answered || question.answer === undefined)
        .toSorted((a, b) => a.createdAt - b.createdAt);
      if (found.length === 0) return toolText(answered ? "No questions." : "No open questions.");
      const shown = found.slice(-MAX_QUESTIONS);
      const left = found.length - shown.length;
      return toolText(
        [
          ...(left === 0 ? [] : [`${left} older ones are not shown: use \`node\`.`]),
          ...shown.map(show),
        ].join("\n\n"),
      );
    },
  });
}
