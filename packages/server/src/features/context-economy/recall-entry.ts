/**
 * `recall` for the `#N` refs in a pi-vcc compaction summary (M3 slice 5). `N` is a Durable entry
 * id (./compaction/vcc-input.ts uses entry ids as pi-vcc's `sourceIndex`), so the original
 * message is read from the store, not from the condensed-milk records of tool results.
 */
import type { Message } from "@earendil-works/pi-ai";
import { toolResultText } from "./vendor/condensed-milk/recall";

/** Entries read after `#N` to find the results of its tool calls. */
export const ENTRY_FOLLOW_MAX = 64;

/**
 * The entry id in `#N` / `N`, or `undefined` when `id` is not all digits. A 10-digit id is also a
 * valid 10-hex result id; the caller tries the result first (`ambiguous: true`).
 */
export function parseEntryRef(
  id: string | undefined,
): { readonly entryId: number; readonly ambiguous: boolean } | undefined {
  const digits = id?.trim().replace(/^#/, "");
  if (digits === undefined || !/^\d{1,15}$/.test(digits)) return undefined;
  const entryId = Number(digits);
  if (!Number.isSafeInteger(entryId) || entryId < 1) return undefined;
  return { entryId, ambiguous: digits.length === 10 };
}

/** The fields of a Durable `EntryRecord` this file reads; every `EntryRecord` is one. */
export type StoredEntry = {
  readonly id: number;
  readonly kind: string;
  readonly model?: readonly Message[];
};

function userText(content: Extract<Message, { role: "user" }>["content"]): string {
  if (typeof content === "string") return content;
  return content.map((part) => (part.type === "text" ? part.text : `[${part.type}]`)).join("\n");
}

function messageLines(message: Message): string[] {
  switch (message.role) {
    case "user":
      return [`user:`, userText(message.content)];
    case "assistant": {
      const lines = ["assistant:"];
      for (const block of message.content) {
        if (block.type === "text") lines.push(block.text);
        else if (block.type === "toolCall")
          lines.push(`→ ${block.name} ${JSON.stringify(block.arguments)}`);
      }
      return lines;
    }
    case "toolResult":
      return [
        `← ${message.toolName}${message.isError ? " (error)" : ""}:`,
        toolResultText(message),
      ];
    default:
      return [];
  }
}

/**
 * The text of entry `first` and, for an assistant message, the results of its tool calls from
 * `following` (the entries after it, oldest first). `undefined` when the entry holds no message.
 */
export function renderEntry(input: {
  readonly first: StoredEntry;
  readonly following: readonly StoredEntry[];
}): string | undefined {
  const message = input.first.model?.[0];
  if (message === undefined) return undefined;
  const lines = messageLines(message);
  if (message.role === "assistant") {
    const pending = new Set(
      message.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : [])),
    );
    for (const entry of input.following) {
      if (pending.size === 0) break;
      const result = entry.model?.[0];
      if (result?.role !== "toolResult" || !pending.has(result.toolCallId)) break;
      pending.delete(result.toolCallId);
      lines.push("", ...messageLines(result));
    }
  }
  return lines.join("\n");
}
