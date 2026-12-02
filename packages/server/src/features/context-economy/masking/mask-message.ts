/**
 * M3 masking, one message at a time: the placeholder that replaces an old tool result, and the
 * copy of an assistant message whose long tool-call arguments are replaced. Pure and deterministic:
 * the same message always gives the same bytes, so a mask written to storage renders exactly as the
 * request that first sent it.
 *
 * Ids match the ones `recall` computes from the stored originals (vendored condensed-milk
 * `buildRecords`): a result is `shortId(toolCallId, result timestamp)`, arguments are
 * `argsId(toolCallId, assistant timestamp)`.
 */
import type {
  AssistantMessage,
  JsonObject,
  ToolCall,
  ToolResultMessage,
} from "@earendil-works/pi-ai";
import { z } from "zod";
import { type CommandTools, commandOf } from "../command";
import { argsId, maskArgs } from "../vendor/condensed-milk/args-mask";
import { labelKey, toolResultText } from "../vendor/condensed-milk/recall";
import { countLines, formatSize, shortId } from "../vendor/condensed-milk/text-metrics";
import { RECALL_TOOL_NAME } from "../sections";

/** Every masked text starts with this, so the guard and the planner can recognise one. */
export const PLACEHOLDER_PREFIX = "[cm-masked ";

/** arbitrary: a placeholder line stays readable; the full label is in `recall`'s listing. */
const LABEL_CHARS_MAX = 160;
/** arbitrary: enough of the first line to tell two results of one command apart. */
const FIRST_LINE_CHARS_MAX = 100;

const JsonObjectSchema = z.record(z.string(), z.json());

/**
 * The one-line label of a call: its command line, its `path`, or its compact arguments. Same order
 * as the vendored `callLabel`, with canopy's command tools (`run` argv) first.
 */
export function callLabel(input: {
  readonly call: Pick<ToolCall, "name" | "arguments">;
  readonly commandTools: CommandTools;
}): string {
  const { call } = input;
  const command = commandOf({
    tools: input.commandTools,
    toolName: call.name,
    args: call.arguments,
  });
  const path = call.arguments["path"];
  const raw = command ?? (typeof path === "string" ? path : JSON.stringify(call.arguments));
  return labelKey(raw).slice(0, LABEL_CHARS_MAX);
}

function firstLine(text: string): string {
  const line = text.split("\n").find((candidate) => candidate.trim() !== "") ?? "";
  const trimmed = line.trim();
  return trimmed.length > FIRST_LINE_CHARS_MAX
    ? `${trimmed.slice(0, FIRST_LINE_CHARS_MAX)}…`
    : trimmed;
}

/** The id `recall` lists for this stored result. */
export function resultId(message: ToolResultMessage): string {
  return shortId(message.toolCallId, message.timestamp);
}

/**
 * The placeholder for one tool result, or `undefined` when it would not save characters or the
 * result holds an image (images stay: the plan leaves them to a later decision).
 */
export function maskResultMessage(input: {
  readonly message: ToolResultMessage;
  readonly label: string;
}): ToolResultMessage | undefined {
  const { message } = input;
  if (message.content.some((block) => block.type !== "text")) return undefined;
  const text = toolResultText(message);
  const head = firstLine(text);
  const placeholder =
    `${PLACEHOLDER_PREFIX}${message.toolName} #${resultId(message)}] ${input.label} ` +
    `(${countLines(text)} lines, ${formatSize(text.length)}; ${RECALL_TOOL_NAME} returns it)` +
    (head === "" ? "" : `\n${head}`);
  if (placeholder.length >= text.length) return undefined;
  return { ...message, content: [{ type: "text", text: placeholder }] };
}

/**
 * A copy of `message` with the long `write`/`edit`/`bash` arguments of each call replaced by an
 * argument placeholder, or `undefined` when no call has one. Only `arguments` of tool calls change:
 * text and thinking blocks, signatures and every other field keep their exact values.
 */
export function maskAssistantArgs(
  message: AssistantMessage,
): { readonly message: AssistantMessage; readonly savedChars: number } | undefined {
  let savedChars = 0;
  const content = message.content.map((block) => {
    if (block.type !== "toolCall") return block;
    const id = argsId(block.id, message.timestamp);
    const masked = maskArgs(
      block.name,
      block.arguments,
      (what, vars) =>
        `${PLACEHOLDER_PREFIX}arg #${id}] ${what} (${vars.n} lines, ${vars.size}; ${RECALL_TOOL_NAME} returns it)`,
    );
    if (masked === null) return block;
    const parsed = JsonObjectSchema.safeParse(masked.args);
    if (!parsed.success) return block;
    savedChars += masked.saved;
    const args: JsonObject = parsed.data;
    return { ...block, arguments: args };
  });
  if (savedChars === 0) return undefined;
  return { message: { ...message, content }, savedChars };
}

/** Whether `text` already is a placeholder (a mask never masks its own output). */
export function isPlaceholder(text: string): boolean {
  return text.startsWith(PLACEHOLDER_PREFIX);
}
