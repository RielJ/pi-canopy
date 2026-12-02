/**
 * Maps the entries a Durable compaction replaces to pi-vcc's compile input. Reads each entry's stored
 * `model` messages, the originals (the hook's `messages` is the model context, which masking edits),
 * and numbers every message with its Durable entry id, so the summary's `#N` refs resolve with
 * `recall`. The earlier summary comes from the head marker, the first entry when one exists.
 */
import type { Message } from "@earendil-works/pi-ai";
import { CompactionEntry } from "@earendil-works/pi-durable";

/** The fields of a Durable `EntryRecord` the mapping reads; every `EntryRecord` is one. */
export type VccEntry = {
  readonly id: number;
  readonly kind: string;
  readonly model?: readonly Message[];
};

/** Durable wraps each summary in these (pi-durable 1.6.0 dist/harness/compaction.js, placeSummary). */
const SUMMARY_PREFIX =
  "The conversation history before this point was compacted into the following summary:\n\n<summary>\n";
const SUMMARY_SUFFIX = "\n</summary>";

/**
 * Entry kinds whose user-role text the user wrote, or that states the node's task. Other user-role
 * entries (`canopy.node_message`, `canopy.child_question`, ...) are injected by pi-canopy: they stay
 * in the brief but not in pi-vcc's "User Messages" section.
 */
const AUTHORED_KINDS: ReadonlySet<string> = new Set(["pi.user", "canopy.feature_brief"]);

export type VccInput = {
  readonly messages: readonly Message[];
  /** Durable entry id per message, parallel to `messages`. */
  readonly sourceIndices: readonly number[];
  readonly previousSummary: string | undefined;
};

/** The summary text inside a head marker, without Durable's wrapping. */
export function headMarkerSummary(entry: VccEntry): string | undefined {
  if (entry.kind !== CompactionEntry.kind) return undefined;
  const message = entry.model?.[0];
  if (message?.role !== "user") return undefined;
  const text =
    typeof message.content === "string"
      ? message.content
      : message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
  const start = text.startsWith(SUMMARY_PREFIX) ? SUMMARY_PREFIX.length : 0;
  const end = text.endsWith(SUMMARY_SUFFIX) ? text.length - SUMMARY_SUFFIX.length : text.length;
  const summary = text.slice(start, end).trim();
  return summary === "" ? undefined : summary;
}

export function vccInput(entries: readonly VccEntry[]): VccInput {
  const messages: Message[] = [];
  const sourceIndices: number[] = [];
  let previousSummary: string | undefined;
  entries.forEach((entry, index) => {
    if (index === 0 && entry.kind === CompactionEntry.kind) {
      previousSummary = headMarkerSummary(entry);
      return;
    }
    for (const message of entry.model ?? []) {
      // Mid-conversation system messages are prompt-section patches, not conversation.
      if (message.role === "system") continue;
      if (message.role === "user" && !AUTHORED_KINDS.has(entry.kind)) {
        const injected: Message & { readonly injected: true } = { ...message, injected: true };
        messages.push(injected);
      } else {
        messages.push(message);
      }
      sourceIndices.push(entry.id);
    }
  });
  return { messages, sourceIndices, previousSummary };
}
