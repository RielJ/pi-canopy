/**
 * pi's session file as the port's `TranscriptEntry` list (TR-1). Read-only: a host appends to the
 * file, this folds what is saved.
 *
 * - Only the active branch is shown: from the last entry up its `parentId` chain.
 * - A `toolResult` message is joined into the assistant part that made the call; it has no entry.
 * - `part` indexes follow pi's `content` array one to one, so a live reply's part `n` and the saved
 *   reply's part `n` are the same block.
 * - A usage entry follows the last assistant entry of each run of assistant entries (the turn's
 *   last reply, CT-2) and carries the sum of the run's replies. No reply in the run reported usage:
 *   no entry (US-2).
 * - What the shape cannot express becomes a `notice` with plain text: a `!command` is a `command`
 *   notice, a shown extension message a `custom` one, a compaction or branch summary `compaction`.
 */
import type { OrdinalEntry } from "@pi-canopy/host/protocol/session-entries";
import { JsonObjectSchema } from "@pi-canopy/shared/json";
import type { ReplyEnd } from "@pi-canopy/shared/transcript/transcript-rows";
import type {
  AssistantPart,
  ImagePart,
  UserPart,
} from "@pi-canopy/shared/transcript/transcript-parts";
import type { UsageView } from "@pi-canopy/shared/usage";
import { z } from "zod";
import { EntryKeySchema } from "../../port/ids";
import type { TranscriptEntry } from "../../port/transcript";
import { type ToolOutcome, toolCallView } from "./tool-calls";

const TextBlock = z.looseObject({ type: z.literal("text"), text: z.string() });
const ImageBlock = z.looseObject({
  type: z.literal("image"),
  data: z.string(),
  mimeType: z.string().min(1),
});
const ThinkingBlock = z.looseObject({
  type: z.literal("thinking"),
  thinking: z.string(),
  redacted: z.boolean().optional(),
});
const ToolCallBlock = z.looseObject({
  type: z.literal("toolCall"),
  id: z.string().min(1),
  name: z.string().min(1),
  arguments: z.unknown(),
});
const Content = z.array(
  z.union([TextBlock, ImageBlock, ThinkingBlock, ToolCallBlock, z.looseObject({})]),
);

const PiUsage = z.looseObject({
  input: z.number().min(0),
  output: z.number().min(0),
  cacheRead: z.number().min(0).optional(),
  cacheWrite: z.number().min(0).optional(),
});

const StopReason = z.enum(["pending", "stop", "length", "toolUse", "error", "aborted", "deferred"]);

const UserMessage = z.looseObject({
  role: z.literal("user"),
  content: z.union([z.string(), Content]),
  timestamp: z.number().optional(),
});
const AssistantMessage = z.looseObject({
  role: z.literal("assistant"),
  content: Content,
  model: z.string().optional(),
  usage: PiUsage.optional(),
  stopReason: StopReason.optional(),
  errorMessage: z.string().optional(),
  timestamp: z.number().optional(),
});
const ToolResultMessage = z.looseObject({
  role: z.literal("toolResult"),
  toolCallId: z.string().min(1),
  content: Content,
  details: z.unknown().optional(),
  isError: z.boolean().optional(),
});
const BashExecutionMessage = z.looseObject({
  role: z.literal("bashExecution"),
  command: z.string(),
  output: z.string(),
  exitCode: z.number().optional(),
  cancelled: z.boolean().optional(),
});
const MessageEntry = z.looseObject({ message: z.unknown() });
const CompactionEntry = z.looseObject({ tokensBefore: z.number().optional() });
const CustomMessageEntry = z.looseObject({
  display: z.boolean().optional(),
  content: z.union([z.string(), Content]),
});

type Block = z.infer<typeof Content>[number];
type Entry = OrdinalEntry["entry"];

const NOTICE_TEXT_MAX = 2_000;

function key(id: string) {
  return EntryKeySchema.parse(id);
}

function savedAt(entry: Entry): number | undefined {
  const parsed = Date.parse(entry.timestamp);
  return Number.isNaN(parsed) ? undefined : parsed;
}

function timeOf(entry: Entry, stamped: number | undefined): number | undefined {
  return stamped ?? savedAt(entry);
}

function textOf(blocks: readonly Block[]): string {
  return blocks
    .flatMap((block) => {
      const text = TextBlock.safeParse(block);
      return text.success ? [text.data.text] : [];
    })
    .join("\n");
}

function imagesOf(blocks: readonly Block[]): ImagePart[] {
  return blocks.flatMap((block) => {
    const image = ImageBlock.safeParse(block);
    return image.success
      ? [{ type: "image" as const, mimeType: image.data.mimeType, data: image.data.data }]
      : [];
  });
}

function userParts(content: string | readonly Block[]): UserPart[] {
  if (typeof content === "string") return [{ type: "text", markdown: content }];
  return content.flatMap((block): UserPart[] => {
    const text = TextBlock.safeParse(block);
    if (text.success) return [{ type: "text", markdown: text.data.text }];
    return imagesOf([block]);
  });
}

function clip(text: string): string {
  return text.length > NOTICE_TEXT_MAX ? `${text.slice(0, NOTICE_TEXT_MAX - 1)}…` : text;
}

/** How a reply ended; `undefined` is `done`. */
function endOf(reason: z.infer<typeof StopReason> | undefined): ReplyEnd | undefined {
  switch (reason) {
    case "error":
      return "error";
    case "aborted":
      return "stopped";
    case "length":
      return "outputLimit";
    case "stop":
    case "toolUse":
    case "pending":
    case "deferred":
    case undefined:
      return undefined;
    default: {
      const _exhaustive: never = reason;
      return _exhaustive;
    }
  }
}

const ToolResult = z.looseObject({ content: Content.catch([]), details: z.unknown().optional() });

/**
 * A live tool result (`tool_execution_end`'s `result`), shaped the way the saved tool result entry
 * reads back, so a live call and its saved copy agree.
 */
export function liveToolOutcome(args: {
  readonly result: unknown;
  readonly isError: boolean;
}): ToolOutcome {
  const parsed = ToolResult.safeParse(args.result);
  const content = parsed.success ? parsed.data.content : [];
  return {
    text: textOf(content),
    images: imagesOf(content),
    isError: args.isError,
    details: parsed.success ? parsed.data.details : undefined,
  };
}

export function isToolResult(entry: Entry): boolean {
  const message = MessageEntry.safeParse(entry);
  return message.success && ToolResultMessage.safeParse(message.data.message).success;
}

/** Every tool result in the branch, by the call it answers. */
function outcomesOf(branch: readonly Entry[]): Map<string, ToolOutcome> {
  const outcomes = new Map<string, ToolOutcome>();
  for (const entry of branch) {
    const message = MessageEntry.safeParse(entry);
    if (!message.success) continue;
    const result = ToolResultMessage.safeParse(message.data.message);
    if (!result.success) continue;
    outcomes.set(result.data.toolCallId, {
      text: textOf(result.data.content),
      images: imagesOf(result.data.content),
      isError: result.data.isError ?? false,
      details: result.data.details,
    });
  }
  return outcomes;
}

/** The entries from the root to the last one, following `parentId`. */
export function activeBranch(entries: readonly OrdinalEntry[]): Entry[] {
  const byId = new Map(entries.map(({ entry }) => [entry.id, entry]));
  const branch: Entry[] = [];
  const seen = new Set<string>();
  let current = entries.at(-1)?.entry;
  while (current !== undefined && !seen.has(current.id)) {
    seen.add(current.id);
    branch.push(current);
    current = current.parentId === null ? undefined : byId.get(current.parentId);
  }
  return branch.reverse();
}

function assistantParts(args: {
  readonly content: readonly Block[];
  readonly cwd: string;
  readonly outcomes: ReadonlyMap<string, ToolOutcome>;
  readonly isRunning: (callId: string) => boolean;
}): AssistantPart[] {
  const { content, cwd, outcomes, isRunning } = args;
  return content.flatMap((block): AssistantPart[] => {
    const text = TextBlock.safeParse(block);
    if (text.success) return [{ type: "text", markdown: text.data.text }];
    const thinking = ThinkingBlock.safeParse(block);
    if (thinking.success) {
      return [
        {
          type: "thinking",
          text: thinking.data.thinking,
          redacted: thinking.data.redacted ?? false,
        },
      ];
    }
    const call = ToolCallBlock.safeParse(block);
    if (!call.success) return [];
    const args = JsonObjectSchema.safeParse(call.data.arguments);
    const outcome = outcomes.get(call.data.id);
    return [
      toolCallView({
        id: call.data.id,
        name: call.data.name,
        args: args.success ? args.data : {},
        cwd,
        pending: isRunning(call.data.id) ? "running" : "unanswered",
        ...(outcome === undefined ? {} : { outcome }),
      }),
    ];
  });
}

function isZero(usage: z.infer<typeof PiUsage>): boolean {
  return (
    usage.input === 0 &&
    usage.output === 0 &&
    (usage.cacheRead ?? 0) === 0 &&
    (usage.cacheWrite ?? 0) === 0
  );
}

function sumUsage(replies: readonly z.infer<typeof AssistantMessage>[]): UsageView | undefined {
  let input = 0;
  let output = 0;
  let cacheRead: number | null = null;
  let cacheWrite: number | null = null;
  let model = "";
  let reported = false;
  for (const reply of replies) {
    if (reply.model !== undefined && reply.model !== "") model = reply.model;
    const usage = reply.usage;
    // pi fills zeros when a provider reports nothing, and skips all-zero usage itself: unknown,
    // not zero (US-2).
    if (usage === undefined || isZero(usage)) continue;
    reported = true;
    input += usage.input;
    output += usage.output;
    if (usage.cacheRead !== undefined) cacheRead = (cacheRead ?? 0) + usage.cacheRead;
    if (usage.cacheWrite !== undefined) cacheWrite = (cacheWrite ?? 0) + usage.cacheWrite;
  }
  if (!reported) return undefined;
  return {
    model,
    input: Math.round(input),
    output: Math.round(output),
    cacheRead: cacheRead === null ? null : Math.round(cacheRead),
    cacheWrite: cacheWrite === null ? null : Math.round(cacheWrite),
  };
}

function bashNotice(entry: Entry, message: z.infer<typeof BashExecutionMessage>): TranscriptEntry {
  const status =
    message.cancelled === true
      ? "cancelled"
      : message.exitCode === undefined
        ? ""
        : `exit ${message.exitCode}`;
  const tail = message.output.trim() === "" ? "" : `\n${clip(message.output.trim())}`;
  return {
    kind: "notice",
    key: key(entry.id),
    notice: "command",
    text: `$ ${message.command}${status === "" ? "" : ` (${status})`}${tail}`,
  };
}

/** Ends the key of a run's usage entry; the rest is the id of the run's last reply. */
export const USAGE_KEY = ":usage";

/**
 * The transcript of one session file's entries. `cwd` makes tool paths repo-relative. The file does
 * not say whether a call without a result still runs, so `isRunning` does; without it none does.
 */
export function transcriptFromEntries(args: {
  readonly entries: readonly OrdinalEntry[];
  readonly cwd: string;
  readonly isRunning?: (callId: string) => boolean;
}): TranscriptEntry[] {
  const { isRunning = () => false } = args;
  const branch = activeBranch(args.entries);
  const outcomes = outcomesOf(branch);
  const out: TranscriptEntry[] = [];
  /** The replies since the last non-assistant entry; their usage follows the last one. */
  let run: z.infer<typeof AssistantMessage>[] = [];
  let runKey = "";
  /**
   * When the turn's first message was saved (F50). Saved, not stamped: pi stamps a queued message
   * when the user sends it, and a reply when it starts.
   */
  let turnStart: number | undefined;
  /** The last reply asked for no tool, so what comes next starts a turn. */
  let turnOver = true;

  const closeRun = () => {
    const usage = sumUsage(run);
    if (usage !== undefined) out.push({ kind: "usage", key: key(`${runKey}${USAGE_KEY}`), usage });
    run = [];
  };

  for (const entry of branch) {
    if (entry.type === "message") {
      const message = MessageEntry.safeParse(entry);
      const raw = message.success ? message.data.message : undefined;
      const assistant = AssistantMessage.safeParse(raw);
      if (assistant.success) {
        const reply = assistant.data;
        const ended = endOf(reply.stopReason);
        const at = timeOf(entry, reply.timestamp);
        const end = savedAt(entry);
        const usage = sumUsage([reply]);
        const elapsedMs =
          end === undefined || turnStart === undefined ? undefined : Math.max(0, end - turnStart);
        turnOver = reply.stopReason !== "toolUse";
        out.push({
          kind: "assistant",
          key: key(entry.id),
          ...(at === undefined ? {} : { at }),
          parts: assistantParts({ content: reply.content, cwd: args.cwd, outcomes, isRunning }),
          ...(elapsedMs === undefined ? {} : { elapsedMs }),
          ...(usage === undefined ? {} : { usage }),
          ...(ended === undefined ? {} : { end: ended }),
          ...(ended === "error"
            ? { error: reply.errorMessage ?? "The model request failed." }
            : {}),
        });
        run.push(reply);
        runKey = entry.id;
        continue;
      }
      if (ToolResultMessage.safeParse(raw).success) continue;
      if (run.length > 0) closeRun();
      const user = UserMessage.safeParse(raw);
      if (user.success) {
        turnStart = savedAt(entry);
        turnOver = false;
        const at = timeOf(entry, user.data.timestamp);
        out.push({
          kind: "user",
          key: key(entry.id),
          ...(at === undefined ? {} : { at }),
          parts: userParts(user.data.content),
        });
        continue;
      }
      const bash = BashExecutionMessage.safeParse(raw);
      if (bash.success) out.push(bashNotice(entry, bash.data));
      continue;
    }
    if (run.length > 0) closeRun();
    if (entry.type === "compaction") {
      const compaction = CompactionEntry.safeParse(entry);
      const before = compaction.success ? compaction.data.tokensBefore : undefined;
      out.push({
        kind: "notice",
        key: key(entry.id),
        notice: "compaction",
        text:
          before === undefined
            ? "The conversation so far was compacted into a summary."
            : `The conversation so far (${before.toLocaleString("en-US")} tokens) was compacted into a summary.`,
      });
    } else if (entry.type === "branch_summary") {
      out.push({
        kind: "notice",
        key: key(entry.id),
        notice: "compaction",
        text: "The conversation came back from a branch; its summary is in context.",
      });
    } else if (entry.type === "custom_message") {
      if (turnOver) {
        turnStart = savedAt(entry);
        turnOver = false;
      }
      const custom = CustomMessageEntry.safeParse(entry);
      if (!custom.success || custom.data.display !== true) continue;
      const text =
        typeof custom.data.content === "string" ? custom.data.content : textOf(custom.data.content);
      if (text.trim() !== "") {
        out.push({ kind: "notice", key: key(entry.id), notice: "custom", text: clip(text) });
      }
    }
  }
  if (run.length > 0) closeRun();
  return out;
}
