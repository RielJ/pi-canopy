import {
  CANOPY_NOTICE_KIND,
  type CanopyNoticeData,
  NODE_MESSAGE_ENTRY_KIND,
  PULLED_SUMMARY_ENTRY_KIND,
  type PulledSummaryEntryData,
  SYNTHESIS_ENTRY_KIND,
} from "@pi-canopy/shared/threads/transcript-entries";

export const CONVERSATION_ID = 1;

const ZERO_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

export type WireUsage = Partial<Omit<typeof ZERO_USAGE, "cost">>;

export function userEntry(
  id: number,
  text: string,
  images: readonly { data: string; mimeType: string }[] = [],
) {
  return {
    id,
    conversationId: CONVERSATION_ID,
    kind: "pi.user",
    model: [
      {
        role: "user",
        content: [{ type: "text", text }, ...images.map((image) => ({ type: "image", ...image }))],
        timestamp: 1_700_000_000_000 + id,
      },
    ],
  };
}

export type WireAssistantPart =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | { type: "toolCall"; id: string; name: string; arguments: Record<string, unknown> };

export function assistantMessage({
  content,
  usage = {},
  model = "claude-opus-5-5",
  provider = "anthropic",
  stopReason = "stop",
  errorMessage,
}: {
  content: readonly WireAssistantPart[];
  usage?: WireUsage;
  model?: string;
  provider?: string;
  stopReason?: string;
  errorMessage?: string;
}) {
  return {
    role: "assistant",
    content,
    api: "anthropic-messages",
    provider,
    model,
    usage: { ...ZERO_USAGE, ...usage },
    stopReason,
    ...(errorMessage === undefined ? {} : { errorMessage }),
    timestamp: 1_700_000_000_000,
  };
}

export function assistantEntry(id: number, message: ReturnType<typeof assistantMessage>) {
  return { id, conversationId: CONVERSATION_ID, kind: "pi.assistant", model: [message] };
}

/** A Durable bookkeeping entry with no message (`pi.compaction`, `pi.reset`). */
export function noticeEntry(id: number, kind: "pi.compaction" | "pi.reset") {
  return { id, conversationId: CONVERSATION_ID, kind };
}

/** A fork's synthesis input as the server places it: a user message of kind `canopy.synthesis`. */
export function synthesisEntry(id: number, text: string, groupId: string) {
  return { ...userEntry(id, text), kind: SYNTHESIS_ENTRY_KIND, data: { groupId } };
}

/**
 * A Done thread's summary pulled in as context (W10.2), shaped as the server's `pullInTx`
 * (`server/src/features/threads/pull.ts`) writes it: kind `canopy.pulled_summary`, the data, and a
 * user message whose `content` is a string in `pulledSummaryText`'s wording. A client that read
 * only messages would show that text as a bubble.
 */
export function pulledSummaryEntry(id: number, data: PulledSummaryEntryData) {
  return {
    id,
    conversationId: CONVERSATION_ID,
    kind: PULLED_SUMMARY_ENTRY_KIND,
    model: [
      {
        role: "user",
        content: `[Pulled summary] The summary of the finished thread "${data.title}":\n\n${data.summary}`,
        timestamp: 1_700_000_000_000 + id,
      },
    ],
    data,
  };
}

/** A message another mock node sent into this thread (tree workflow C5a). */
export function nodeMessageEntry(id: number, data: PulledSummaryEntryData) {
  return {
    ...userEntry(id, data.summary),
    kind: NODE_MESSAGE_ENTRY_KIND,
    data,
  };
}

/** A pi-canopy system notice (`canopy.notice`, M4.2): display only, no model message. */
export function canopyNoticeEntry(id: number, data: CanopyNoticeData) {
  return { id, conversationId: CONVERSATION_ID, kind: CANOPY_NOTICE_KIND, data };
}

export function toolResultEntry(
  id: number,
  {
    toolCallId,
    toolName,
    text,
    images = [],
    isError = false,
    details,
  }: {
    toolCallId: string;
    toolName: string;
    text: string;
    images?: readonly { data: string; mimeType: string }[];
    isError?: boolean;
    /** The tool's structured result, e.g. the `run` tool's `{ exitCode, cwd }`. */
    details?: Record<string, unknown>;
  },
) {
  return {
    id,
    conversationId: CONVERSATION_ID,
    kind: "pi.tool-result",
    model: [
      {
        role: "toolResult",
        toolCallId,
        toolName,
        content: [{ type: "text", text }, ...images.map((image) => ({ type: "image", ...image }))],
        ...(details === undefined ? {} : { details }),
        isError,
        timestamp: 1_700_000_000_000 + id,
      },
    ],
  };
}

export function threadView({
  entries,
  docs = {},
  before,
}: {
  entries: readonly unknown[];
  docs?: Record<string, unknown>;
  before?: number;
}) {
  return {
    conversation: { id: CONVERSATION_ID },
    entries,
    ...(before === undefined ? {} : { before }),
    docs,
  };
}

/** A 1×1 transparent PNG, base64. */
export const TINY_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";
