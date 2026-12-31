/**
 * `ask` and `reply`: a node asks another node or the user, and stops until the answer comes.
 * `withdraw_question` takes back a question of `ask` or `ask_user`.
 */
import {
  ASK_TOOL_NAME,
  AskArgsSchema,
  askSentText,
  REPLY_TOOL_NAME,
  ReplyArgsSchema,
  WITHDRAW_QUESTION_TOOL_NAME,
  WithdrawQuestionArgsSchema,
} from "@pi-canopy/shared/canopy-tools/messaging";
import type { AskKind } from "@pi-canopy/shared/cards/cards";
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import { z } from "zod";
import type { CardAnswers } from "../cards/answer-card";
import { END_YOUR_TURN } from "../cards/ask-user";
import type { Found } from "../children/subtree";
import { idAndTitle, nodeByRef } from "../messages/node-texts";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import {
  defineLoadingTool,
  defineNodeTool,
  type NodeTool,
  toolError,
  toolText,
} from "../tools/define-tool";
import { type HandFiles, withFiles } from "../worktrees/hand-files";
import type { Asks } from "./asks";

const USER_KINDS: ReadonlySet<AskKind> = new Set(["product", "secret", "permission"]);

/** Only the targets that are built: no `{ ownerOf }` and no driver. */
const AskToolArgsSchema = AskArgsSchema.omit({ to: true, escalate: true }).extend({
  to: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .describe(
      'Who answers: "parent", "you" (the user), or the ID (3A.4A) or title of a node in this tree.',
    ),
});

/** The node `ref` names, or null for the user. */
function targetOf({
  records,
  asker,
  ref,
}: {
  records: Pick<ThreadRecords, "listThreads">;
  asker: ThreadRecord;
  ref: string;
}): Found<ThreadId | null> {
  if (ref === "you") return { ok: true, value: null };
  if (ref === "parent") return { ok: true, value: asker.parentId };
  const members = records.listThreads({ treeId: asker.treeId, archived: true });
  const byRef = nodeByRef(members, ref);
  const titled = members.filter((thread) => thread.title === ref);
  const running = titled.filter((thread) => thread.lifecycle === "active");
  const found =
    byRef ?? (titled.length === 1 ? titled[0] : running.length === 1 ? running[0] : undefined);
  if (found === undefined) {
    const nodes = members
      .filter((thread) => thread.lifecycle === "active" && thread.id !== asker.id)
      .map((thread) => `- ${idAndTitle(thread)}`);
    return {
      ok: false,
      error:
        `${titled.length > 1 ? "More than one node" : "No node"} in this tree is titled "${ref}". ` +
        (nodes.length === 0 ? "No other node runs now." : `Use an ID:\n${nodes.join("\n")}`),
    };
  }
  return found.id === asker.id
    ? { ok: false, error: "You cannot ask yourself." }
    : { ok: true, value: found.id };
}

export function createAskTools({
  records,
  asks,
  answers,
  kick,
  handFiles,
}: {
  records: Pick<ThreadRecords, "getThread" | "listThreads">;
  asks: Pick<Asks, "send" | "reply" | "withdraw">;
  answers: Pick<CardAnswers, "withdraw">;
  kick: (treeId: TreeId) => void;
  handFiles: HandFiles;
}): { readonly ask: NodeTool; readonly reply: NodeTool; readonly withdraw_question: NodeTool } {
  const kickTreeOf = async (threadId: ThreadId): Promise<void> => {
    const treeId = records.getThread(threadId)?.treeId;
    if (treeId !== undefined) kick(treeId);
  };
  return {
    ask: defineNodeTool({
      name: ASK_TOOL_NAME,
      description:
        "Ask your parent, another node or the user a question you cannot answer yourself. The " +
        "call returns at once; end your turn after it, and the answer arrives as your next message.",
      args: AskToolArgsSchema,
      execute({ to, kind, question }, call) {
        const asker = records.getThread(call.threadId);
        if (asker === undefined) return toolError("This node has no record.");
        const target: Found<ThreadId | null> = USER_KINDS.has(kind)
          ? { ok: true, value: null }
          : targetOf({ records, asker, ref: to });
        if (!target.ok) return toolError(target.error);
        const ask = asks.send({ threadId: asker.id, to: target.value, kind, question });
        const sentTo = ask.to === null ? null : (records.getThread(ask.to)?.title ?? ask.to);
        return {
          ...toolText(`${askSentText({ id: ask.id, to: sentTo })}${END_YOUR_TURN}`),
          afterCommit: async () => kick(asker.treeId),
        };
      },
    }),
    reply: defineLoadingTool({
      name: REPLY_TOOL_NAME,
      description: "Answer a question another node asked you, with the ask id from its message.",
      args: ReplyArgsSchema,
      load: ({ files = [] }, threadId) => handFiles({ from: threadId, files }),
      execute({ askId, answer }, call, copies) {
        const replied = asks.reply({
          askId,
          answer: withFiles(answer, copies),
          by: call.threadId,
        });
        if (!replied.ok) return toolError(replied.error);
        return {
          ...toolText("Your answer was sent."),
          afterCommit: () => kickTreeOf(call.threadId),
        };
      },
    }),
    withdraw_question: defineNodeTool({
      name: WITHDRAW_QUESTION_TOOL_NAME,
      description:
        "Take back a question you asked with `ask` or `ask_user`, when you have the answer or no " +
        "longer need it. Nobody is asked any more, and you can go on with your turn.",
      args: WithdrawQuestionArgsSchema,
      execute({ askId }, call) {
        const by = call.threadId;
        const withdrawn = answers.withdraw({ cardId: askId, by }) ?? asks.withdraw({ askId, by });
        if (!withdrawn.ok) return toolError(withdrawn.error);
        return {
          ...toolText("The question was withdrawn. Go on with your work."),
          afterCommit: () => kickTreeOf(by),
        };
      },
    }),
  };
}
