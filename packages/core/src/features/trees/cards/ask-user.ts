/**
 * `ask_user`, also under the pi CLI's name `ask_user_question`: each question becomes a card, and
 * the call returns at once. The node gets one message when every card of the call is answered.
 */
import {
  ASK_USER_MAX_QUESTIONS,
  type AskUserArgs,
  AskUserArgsSchema,
  type AskUserQuestion,
  AskUserToolInputSchema,
  type AskUserToolName,
} from "@pi-canopy/shared/canopy-tools/ask-user";
import { CARD_TEXT_MAX, type CardPrompt } from "@pi-canopy/shared/cards/cards";
import type { TreeId } from "@pi-canopy/shared/keys";
import type { ThreadRecords } from "../records/thread-records";
import { defineNodeTool, type NodeTool, toolError, toolText } from "../tools/define-tool";
import type { CardStore } from "./card-store";

/** What a parked node must do next; every asking tool ends its result with it. */
export const END_YOUR_TURN =
  "End your turn now: the answer arrives as your next message. Do not guess it.";

/** A select card has no place for option descriptions, so its title lists them. */
function selectPrompt({ question, options, multiSelect }: AskUserQuestion): CardPrompt {
  const details = options
    .filter((option) => option.description !== "")
    .map((option) => `- **${option.label}**: ${option.description}`);
  const parts = [
    question,
    ...(details.length > 0 ? [details.join("\n")] : []),
    ...(multiSelect ? ["To pick several, type them as your answer."] : []),
  ];
  const title = parts.join("\n\n");
  return {
    kind: "select",
    title: title.length <= CARD_TEXT_MAX ? title : question,
    options: options.map((option) => option.label),
  };
}

const promptsOf = (args: AskUserArgs): { question: string; prompt: CardPrompt }[] =>
  "question" in args
    ? [{ question: args.question, prompt: { kind: "input", title: args.question } }]
    : args.questions.map((each) => ({ question: each.question, prompt: selectPrompt(each) }));

export function createAskUserTools({
  records,
  cards,
  kick,
}: {
  records: Pick<ThreadRecords, "getThread">;
  cards: Pick<CardStore, "open">;
  kick: (treeId: TreeId) => void;
}): Readonly<Record<AskUserToolName, NodeTool>> {
  const define = (name: AskUserToolName): NodeTool =>
    defineNodeTool({
      name,
      description:
        "Ask the user something only they can decide. Use `questions` " +
        `(1-${ASK_USER_MAX_QUESTIONS}, each with options) for choices, or \`question\` for one ` +
        "free-text question. The call returns at once; end your turn after it, and the answers " +
        "arrive together as your next message.",
      args: AskUserToolInputSchema,
      execute(input, call) {
        const parsed = AskUserArgsSchema.safeParse(input);
        if (!parsed.success) {
          return toolError(parsed.error.issues.map((issue) => issue.message).join("\n"));
        }
        const prompts = promptsOf(parsed.data);
        if (prompts.some(({ question }) => question.length > CARD_TEXT_MAX)) {
          return toolError(`A question has at most ${CARD_TEXT_MAX} characters.`);
        }
        prompts.forEach(({ question, prompt }, index) =>
          cards.open({
            threadId: call.threadId,
            sourceKey: `ask-user:${call.key}:${index}`,
            content: { kind: "prompt", origin: "canopy", prompt },
            purpose: { kind: "askUser", callKey: call.key, question },
          }),
        );
        const sent = prompts.length === 1 ? "The question was" : "The questions were";
        return {
          ...toolText(`${sent} sent to the user. ${END_YOUR_TURN}`),
          // A parked child leaves room for the next one.
          async afterCommit() {
            const treeId = records.getThread(call.threadId)?.treeId;
            if (treeId !== undefined) kick(treeId);
          },
        };
      },
    });
  return { ask_user: define("ask_user"), ask_user_question: define("ask_user_question") };
}
