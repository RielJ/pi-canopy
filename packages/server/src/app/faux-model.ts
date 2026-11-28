/**
 * The offline model behind `just start-faux` (`main-faux.ts`): pi-ai's faux provider with one
 * scripted reply that answers every request. Kept apart from `main-faux.ts`, which has top-level
 * side effects, so tests can boot the real server on the same model.
 *
 * Replies, by the newest message:
 * - The completion turn's input (`COMPLETION_PROMPT`, sent by `POST /threads/:id/complete`): it
 *   calls `write_summary` with `Faux summary. Last topic: "<newest other user message>".`, so
 *   Complete finishes the branch.
 * - To force a failed summary, send a message containing {@link FAUX_NO_SUMMARY} in the branch
 *   first: the next completion turn after it answers in text and never calls `write_summary`. The
 *   turn after that (Retry) writes the summary again.
 * - The side-quest brief turn (`SIDE_QUEST_BRIEF_HEADER`, sent by the brief writer): the brief
 *   `Faux brief. Goal: <title>. <instruction>`, read from the input's `Side quest:` and
 *   `Instruction:` lines.
 * - The Split with AI turn (`SPLIT_HEADER`, sent by the splitter): `split_threads` with the drafts
 *   {@link FAUX_SPLIT_TITLES}, the second depending on the first.
 * - A message containing {@link FAUX_PLAN} (an Improve driver): `propose_threads` with two discuss
 *   nodes, {@link FAUX_PLAN_TITLES}, under the HEAD.
 * - A clear yes after a `propose_threads` result whose plan it has not launched: `launch_plan` with
 *   that planId and a handoff doc, so the feature starts HEAD-led.
 * - A HEAD-led settle input (`[Fork settled]` naming each branch's id): the HEAD judges the parts
 *   good and calls `mark_feature_done` with {@link FAUX_FEATURE_SUMMARY}.
 * - A tool result: a short text answer, so a tool loop ends.
 * - Anything else: it echoes the newest user message and counts its images, so a driver can prove
 *   what reached the model.
 */
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import type { Provider } from "@earendil-works/pi-ai/models";
import {
  type FauxResponseFactory,
  fauxAssistantMessage,
  fauxProvider,
  fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import {
  LAUNCH_PLAN_TOOL_NAME,
  MARK_FEATURE_DONE_TOOL_NAME,
  PROPOSE_THREADS_TOOL_NAME,
  WRITE_SUMMARY_TOOL_NAME,
} from "@pi-canopy/shared/threads/agent-tools";
import { isClearApproval } from "@/features/improve/driver/approval";
import { COMPLETION_PROMPT } from "@/features/threads/lifecycle/lifecycle";
import { SIDE_QUEST_BRIEF_HEADER } from "@/features/threads/forks/side-quest-briefs";
import { SPLIT_HEADER, SPLIT_THREADS_TOOL_NAME } from "@/features/threads/forks/split";

/** The model a throwaway HOME's settings.json must name. */
export const FAUX_MODEL = { provider: "faux", id: "faux-1" } as const;

/** The reply's fixed opening, for drivers to wait on. */
export const FAUX_REPLY_PREFIX = "Faux reply.";

/** The opening of every summary the faux model writes with `write_summary`. */
export const FAUX_SUMMARY_PREFIX = "Faux summary.";

/** The opening of every side-quest brief the faux model writes. */
export const FAUX_BRIEF_PREFIX = "Faux brief.";

/** The drafts the faux splitter proposes, in order; the second depends on the first. */
export const FAUX_SPLIT_TITLES = ["Faux part 1", "Faux part 2"] as const;

/** Send this to an Improve driver to make it propose {@link FAUX_PLAN_TITLES}. */
export const FAUX_PLAN = "[faux: plan]";

/** The discuss nodes the faux driver proposes, in order, both under the HEAD. */
export const FAUX_PLAN_TITLES = ["Faux node A", "Faux node B"] as const;

/** The summary a faux HEAD marks its feature done with. */
export const FAUX_FEATURE_SUMMARY =
  "1. What shipped: Faux node A and Faux node B.\n2. Commits per branch: none.\n3. Open questions: None.";

/** Send this in a branch to make its next completion turn end without `write_summary`. */
export const FAUX_NO_SUMMARY = "[faux: no summary]";

type UserMessage = Extract<Message, { role: "user" }>;

function isUser(message: Message): message is UserMessage {
  return message.role === "user";
}

function textOf(user: UserMessage): string {
  if (typeof user.content === "string") return user.content;
  return user.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}

function isCompletionInput(text: string): boolean {
  return text.trim() === COMPLETION_PROMPT;
}

/**
 * The completion turn's answer: `write_summary`, unless {@link FAUX_NO_SUMMARY} was sent and this
 * is the first completion turn after it.
 */
function completionReply(users: readonly string[]): AssistantMessage {
  const marker = users.findLastIndex((text) => text.includes(FAUX_NO_SUMMARY));
  const turnsSinceMarker =
    marker === -1 ? 0 : users.slice(marker + 1).filter(isCompletionInput).length;
  if (turnsSinceMarker === 1) {
    return fauxAssistantMessage(`${FAUX_REPLY_PREFIX} No summary this time ${FAUX_NO_SUMMARY}.`);
  }
  const topic = users.findLast((text) => !isCompletionInput(text)) ?? "";
  const summary = `${FAUX_SUMMARY_PREFIX} Last topic: "${topic.trim()}".`;
  return fauxAssistantMessage([fauxToolCall(WRITE_SUMMARY_TOOL_NAME, { summary })], {
    stopReason: "toolUse",
  });
}

/** The brief turn's answer, from the input's `Side quest:` and `Instruction:` lines. */
function briefReply(input: string): AssistantMessage {
  const field = (name: string) =>
    input
      .split("\n")
      .find((line) => line.startsWith(`${name}: `))
      ?.slice(name.length + 2)
      .trim() ?? "";
  const instruction = field("Instruction");
  const goal = `Goal: ${field("Side quest")}.`;
  const brief = instruction === "" || instruction === "none" ? goal : `${goal} ${instruction}`;
  return fauxAssistantMessage(`${FAUX_BRIEF_PREFIX} ${brief}`);
}

/** The splitter's answer: one `split_threads` call with {@link FAUX_SPLIT_TITLES}. */
function splitReply(): AssistantMessage {
  const [first, second] = FAUX_SPLIT_TITLES;
  const call = fauxToolCall(SPLIT_THREADS_TOOL_NAME, {
    threads: [
      { title: first, brief: "Faux brief. Goal: the first part.", mode: "discuss" },
      {
        title: second,
        brief: "Faux brief. Goal: the second part.",
        mode: "discuss",
        dependsOnTitles: [first],
      },
    ],
  });
  return fauxAssistantMessage([call], { stopReason: "toolUse" });
}

/** The driver's plan: two discuss nodes under the HEAD. */
function planReply(): AssistantMessage {
  const threads = FAUX_PLAN_TITLES.map((title) => ({
    title,
    brief: `Faux brief. Goal: ${title}.`,
    mode: "discuss",
  }));
  return fauxAssistantMessage([fauxToolCall(PROPOSE_THREADS_TOOL_NAME, { threads })], {
    stopReason: "toolUse",
  });
}

const PLAN_ID = /^planId: (\S+)$/m;

/** The newest planId a `propose_threads` result named that no `launch_plan` call has used. */
function unlaunchedPlan(messages: readonly Message[]): string | undefined {
  const launched = new Set(
    messages.flatMap((message) =>
      message.role === "assistant"
        ? message.content.flatMap((part) =>
            part.type === "toolCall" && part.name === LAUNCH_PLAN_TOOL_NAME
              ? [String(part.arguments["planId"])]
              : [],
          )
        : [],
    ),
  );
  const planIds = messages.flatMap((message) => {
    if (message.role !== "toolResult" || message.toolName !== PROPOSE_THREADS_TOOL_NAME) return [];
    const text = message.content.flatMap((part) => (part.type === "text" ? [part.text] : []));
    const planId = PLAN_ID.exec(text.join("\n"))?.[1];
    return planId === undefined ? [] : [planId];
  });
  return planIds.findLast((planId) => !launched.has(planId));
}

/** The driver's launch on a clear yes, with a handoff doc so the feature is HEAD-led. */
function launchReply(planId: string): AssistantMessage {
  const brief = {
    title: "Faux feature",
    goal: "Show the HEAD-led flow end to end.",
    acceptanceBar: "Both faux nodes are done.",
    constraints: "None.",
    decisions: [],
    escalation: "The HEAD answers everything itself.",
  };
  return fauxAssistantMessage([fauxToolCall(LAUNCH_PLAN_TOOL_NAME, { planId, brief })], {
    stopReason: "toolUse",
  });
}

/** A HEAD-led settle input names each branch's thread id after its title. */
const HEAD_LED_SETTLE = /^\[Fork settled\][\s\S]*^### .+ \(id [^)]+\): /m;

/** The HEAD's input when the last open node of its tree sat below another node (FR-L6). */
const TREE_DONE_HEADER = "[Tree done]";

/** The HEAD's judgment: every part passes, so it marks the feature done. */
function markDoneReply(): AssistantMessage {
  const call = fauxToolCall(MARK_FEATURE_DONE_TOOL_NAME, { summary: FAUX_FEATURE_SUMMARY });
  return fauxAssistantMessage([call], { stopReason: "toolUse" });
}

function newestUser(messages: readonly Message[]): { text: string; images: number } {
  const user = messages.findLast((message) => message.role === "user");
  if (user === undefined) return { text: "", images: 0 };
  if (typeof user.content === "string") return { text: user.content, images: 0 };
  let text = "";
  let images = 0;
  for (const part of user.content) {
    if (part.type === "text") text += part.text;
    else images += 1;
  }
  return { text, images };
}

/** Answers every request, then queues itself again so the provider never runs dry. */
function echoReply(queue: (next: FauxResponseFactory) => void): FauxResponseFactory {
  const reply: FauxResponseFactory = (context) => {
    queue(reply);
    if (context.messages.at(-1)?.role === "toolResult") {
      return fauxAssistantMessage(`${FAUX_REPLY_PREFIX} The tool finished.`);
    }
    const users = context.messages.filter(isUser).map(textOf);
    const newest = users.at(-1) ?? "";
    if (isCompletionInput(newest)) return completionReply(users);
    if (newest.startsWith(SIDE_QUEST_BRIEF_HEADER)) return briefReply(newest);
    if (newest.startsWith(SPLIT_HEADER)) return splitReply();
    if (newest.includes(FAUX_PLAN)) return planReply();
    if (HEAD_LED_SETTLE.test(newest) || newest.startsWith(TREE_DONE_HEADER)) return markDoneReply();
    const planId = isClearApproval(newest) ? unlaunchedPlan(context.messages) : undefined;
    if (planId !== undefined) return launchReply(planId);
    const { text, images } = newestUser(context.messages);
    return fauxAssistantMessage(
      `${FAUX_REPLY_PREFIX} You said: "${text.trim()}". Images received: ${images}. ` +
        "This answer streams a few characters at a time, so the transcript shows it arriving.",
    );
  };
  return reply;
}

/**
 * The faux provider with the scripted reply installed. `tokensPerSecond` paces the stream: the
 * real entry streams slowly so the transcript shows the answer arriving; tests pass a high rate.
 */
export function createFauxModel({
  tokensPerSecond = 40,
}: { tokensPerSecond?: number } = {}): Provider {
  const faux = fauxProvider({
    provider: FAUX_MODEL.provider,
    models: [
      {
        id: FAUX_MODEL.id,
        name: "Faux (offline)",
        input: ["text", "image"],
        contextWindow: 128_000,
        maxTokens: 16_384,
      },
    ],
    tokensPerSecond,
    tokenSize: { min: 2, max: 4 },
  });
  faux.appendResponses([echoReply((next) => faux.appendResponses([next]))]);
  return faux.provider;
}
