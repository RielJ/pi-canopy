/**
 * Retry a reply that stops at the model's output limit (`stopReason: "length"`).
 *
 * pi-durable treats such a reply as a final answer: a tool call it was still writing is dropped,
 * so nothing runs and the run ends quietly. This extension, selected for every agent:
 *
 * - `onYield`: continues the run with a notice ({@link OUTPUT_LIMIT_NOTICE}) that tells the model
 *   what was cut off, at most {@link OUTPUT_LIMIT_RETRIES} times in a row. After that the answer
 *   stands.
 * - `beforeRequest`: sends a cut-off reply that holds tool calls as its text plus a one-line note
 *   per call. Its thinking and half-written arguments are left out, so they do not eat the output
 *   room of the retry (the room is what is left of the context window after the input). The
 *   missing-result entries pi-durable adds for those calls are left out with them.
 */
import type { Context } from "@earendil-works/chord/context";
import type { AssistantMessage, Message, TextContent } from "@earendil-works/pi-ai";
import { defineExtension, GenerationTask, type HookApi, hook } from "@earendil-works/pi-durable";
import { isOutputLimitNotice, OUTPUT_LIMIT_NOTICE } from "@pi-canopy/shared/threads/output-limit";

export const OUTPUT_LIMIT_EXTENSION = "canopy-output-limit";

/** Retries in a row before a cut-off answer stands. */
export const OUTPUT_LIMIT_RETRIES = 2;

/** Newest entries read to count the retries so far; each retry adds two. */
const RETRY_SCAN = 50;

/** The names of the tool calls a cut-off reply was writing, in order. */
function cutCalls(message: AssistantMessage): string[] {
  return message.content.flatMap((block) => (block.type === "toolCall" ? [block.name] : []));
}

/** The notice that continues the run after `answer` stopped at the output limit. */
export function cutOffNotice(answer: AssistantMessage): string {
  const limit = `Your last reply hit the output limit (${answer.usage.output} tokens)`;
  const calls = cutCalls(answer);
  if (calls.length === 0) {
    return `${OUTPUT_LIMIT_NOTICE} ${limit} and was cut off. Continue from where it stopped, without repeating what you already wrote.`;
  }
  const names = calls.map((name) => `\`${name}\``).join(", ");
  return (
    `${OUTPUT_LIMIT_NOTICE} ${limit} while you were writing ${names}, so nothing ran. ` +
    "Make the call again with much shorter arguments: keep each field brief, and state text that " +
    "several items share once instead of repeating it in each. Think briefly first. If it still " +
    "cannot fit, tell the user instead of trying again."
  );
}

function cutCallIds(message: AssistantMessage): string[] {
  return message.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : []));
}

function isCutToolReply(message: Message): message is AssistantMessage {
  return (
    message.role === "assistant" &&
    message.stopReason === "length" &&
    message.content.some((block) => block.type === "toolCall")
  );
}

/** A cut-off reply as the next request sends it: its text, plus one note per unfinished call. */
export function condenseCutOff(message: AssistantMessage): AssistantMessage {
  const text = message.content.filter((block): block is TextContent => block.type === "text");
  const notes = cutCalls(message).map((name): TextContent => ({
    type: "text",
    text: `[Cut off at the output limit while writing a ${name} call. It did not run.]`,
  }));
  return { ...message, content: [...text, ...notes] };
}

function userText(message: Message): string {
  if (message.role !== "user") return "";
  if (typeof message.content === "string") return message.content;
  return message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("");
}

/**
 * Retries already sent for the current chain of cut-off replies: notices counted back from the
 * newest entry, across the cut-off replies between them, up to the first other message.
 */
async function retriesSoFar(api: HookApi, context: Context): Promise<number> {
  const page = await api.entries({ order: "descending" }, RETRY_SCAN, undefined, context);
  let retries = 0;
  for (const entry of page.items) {
    for (const message of [...(entry.model ?? [])].reverse()) {
      if (message.role === "assistant" && message.stopReason === "length") continue;
      if (isOutputLimitNotice(userText(message))) {
        retries += 1;
        continue;
      }
      return retries;
    }
  }
  return retries;
}

export function createOutputLimitExtension() {
  return defineExtension({
    name: OUTPUT_LIMIT_EXTENSION,
    hooks: [
      hook(GenerationTask, {
        async onYield(answer, api, context) {
          if (answer.stopReason !== "length") return undefined;
          if ((await retriesSoFar(api, context)) >= OUTPUT_LIMIT_RETRIES) return undefined;
          return { continue: cutOffNotice(answer) };
        },
        beforeRequest(request) {
          const cut = request.messages.filter(isCutToolReply);
          if (cut.length === 0) return undefined;
          // pi-durable's context gives each unanswered call a missing-result entry. With the call
          // gone, that entry would answer nothing, and the provider rejects the request.
          const dropped = new Set(cut.flatMap(cutCallIds));
          return {
            messages: request.messages.flatMap((message): Message[] => {
              if (isCutToolReply(message)) return [condenseCutOff(message)];
              if (message.role === "toolResult" && dropped.has(message.toolCallId)) return [];
              return [message];
            }),
          };
        },
      }),
    ],
  });
}
