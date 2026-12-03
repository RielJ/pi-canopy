/**
 * M3 slice 14 counters for the server log: each `recall` and `vcc_recall` call (hit or miss), and
 * each repeated command or read (condensed-milk `dup-calls`). They check that masking does not make
 * a node run things again because their output was masked.
 *
 * One `ToolTask.afterTool` hook observes every top-level call and never changes a result. Counts
 * live in server memory per conversation, so a restart starts them at zero; a fork is a new
 * conversation with its own counts. Masking calls {@link ToolTelemetry.markMasked} after its first
 * mask of a conversation, which splits the counts into before and after.
 */
import {
  type ConversationId,
  hook,
  type HookRegistration,
  type ToolExecutionResult,
  type ToolHookCall,
  ToolTask,
} from "@earendil-works/pi-durable";
import { type CommandTools, commandOf } from "./command";
import { RECALL_TOOL_NAME } from "./sections";
import { VCC_RECALL_TOOL_NAME } from "./vcc-recall-tool";
import {
  callKey,
  type DupCounts,
  type DupTracker,
  newDupTracker,
} from "./vendor/condensed-milk/dup-calls";

/** arbitrary: conversations whose counts are kept; the least recently used one is dropped past it. */
export const TRACKED_CONVERSATIONS_MAX = 256;

export type RecallEvent = {
  readonly conversationId: ConversationId;
  readonly tool: typeof RECALL_TOOL_NAME | typeof VCC_RECALL_TOOL_NAME;
  /** Which argument picked the content: `id`, `match`, `query`, `range`, `expand`, `touched`. */
  readonly by: string;
  /** False when the call found nothing or its arguments were refused. */
  readonly hit: boolean;
  /** Characters returned to the model. */
  readonly chars: number;
};

export type RepeatEvent = DupCounts & {
  readonly conversationId: ConversationId;
  readonly tool: string;
  /** The conversation had been masked before this call. */
  readonly afterMask: boolean;
};

export type ToolTelemetryLog = {
  readonly recall: (event: RecallEvent) => void;
  readonly repeated: (event: RepeatEvent) => void;
};

export type ToolTelemetry = {
  readonly hook: HookRegistration;
  readonly markMasked: (conversationId: ConversationId) => void;
  /** Counts for one conversation, for tests and diagnostics. */
  readonly counts: (conversationId: ConversationId) => DupCounts | undefined;
};

/** Text vcc_recall returns when it found nothing (vendor/pi-vcc recall-run.ts, format-recall.ts). */
const VCC_MISS =
  /^(No messages|No earlier matches|No matches|No entries|No file operations|Cannot expand|Invalid |Page \d+ is outside)/;

function outputText(result: ToolExecutionResult): string {
  return (result.output ?? []).map((item) => (item.type === "text" ? item.text : "")).join("\n");
}

function hasKey(args: unknown, key: string): boolean {
  return typeof args === "object" && args !== null && Object.hasOwn(args, key);
}

function pickedBy(args: unknown, keys: readonly string[]): string {
  return keys.find((key) => hasKey(args, key)) ?? "none";
}

const RECALL_KEYS = ["id", "match"] as const;
// `mode: "touched"` is the only mode that picks content by itself.
const VCC_KEYS = ["expand", "range", "query", "mode"] as const;

function recallEvent(input: {
  readonly call: ToolHookCall;
  readonly result: ToolExecutionResult;
  readonly conversationId: ConversationId;
}): RecallEvent | undefined {
  const { call, result, conversationId } = input;
  const text = outputText(result);
  if (call.name === RECALL_TOOL_NAME) {
    return {
      conversationId,
      tool: RECALL_TOOL_NAME,
      by: pickedBy(call.arguments, RECALL_KEYS),
      hit: result.isError !== true,
      chars: text.length,
    };
  }
  if (call.name === VCC_RECALL_TOOL_NAME) {
    const by = pickedBy(call.arguments, VCC_KEYS);
    return {
      conversationId,
      tool: VCC_RECALL_TOOL_NAME,
      by: by === "mode" ? "touched" : by,
      hit: result.isError !== true && !VCC_MISS.test(text.trimStart()),
      chars: text.length,
    };
  }
  return undefined;
}

export function createToolTelemetry(input: {
  readonly commandTools: CommandTools;
  readonly log: ToolTelemetryLog;
}): ToolTelemetry {
  const trackers = new Map<ConversationId, DupTracker>();
  const trackerOf = (conversationId: ConversationId): DupTracker => {
    const existing = trackers.get(conversationId);
    // Re-insert so the Map's order is least recently used first.
    trackers.delete(conversationId);
    const tracker = existing ?? newDupTracker();
    trackers.set(conversationId, tracker);
    if (trackers.size > TRACKED_CONVERSATIONS_MAX) {
      const oldest = trackers.keys().next();
      if (oldest.done !== true) trackers.delete(oldest.value);
    }
    return tracker;
  };
  const registration = hook(ToolTask, {
    afterTool: (call, result, api) => {
      // Nested calls are a program's own reads, not the model's.
      if (call.parent !== undefined) return undefined;
      const { conversationId } = api;
      const recall = recallEvent({ call, result, conversationId });
      if (recall !== undefined) {
        input.log.recall(recall);
        return undefined;
      }
      const command = commandOf({
        tools: input.commandTools,
        toolName: call.name,
        args: call.arguments,
      });
      const key = callKey({ toolName: call.name, args: call.arguments, command });
      if (key === null) return undefined;
      const tracker = trackerOf(conversationId);
      if (tracker.note(key)) {
        input.log.repeated({
          conversationId,
          tool: call.name,
          afterMask: tracker.masked(),
          ...tracker.counts(),
        });
      }
      return undefined;
    },
  });
  return {
    hook: registration,
    markMasked: (conversationId) => trackerOf(conversationId).markMasked(),
    counts: (conversationId) => trackers.get(conversationId)?.counts(),
  };
}
