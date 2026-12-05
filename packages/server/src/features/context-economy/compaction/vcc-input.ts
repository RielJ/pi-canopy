/**
 * Maps the entries a Durable compaction replaces to pi-vcc's compile input. Reads each entry's stored
 * `model` messages, the originals (the hook's `messages` is the model context, which masking edits),
 * and numbers every message with its Durable entry id, so the summary's `#N` refs resolve with
 * `recall`. The earlier summary comes from the head marker, the first entry when one exists.
 */
import type { Message } from "@earendil-works/pi-ai";
import { CompactionEntry } from "@earendil-works/pi-durable";
import { isBriefUpdate, stripCoordination } from "./coordination";
import { AUTHORED_KINDS, stripUserWords, userText } from "./user-words";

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
 * The thread's first authored message (`pi.user` or `canopy.feature_brief`): a node's brief
 * (3–14k chars in recorded nodes). pi-vcc clips
 * every user message to 300 chars, so the summary carries this one verbatim in a `[Task]` block.
 */
export type VccTask = { readonly entryId: number; readonly text: string };

export type VccInput = {
  readonly messages: readonly Message[];
  /** Durable entry id per message, parallel to `messages`. */
  readonly sourceIndices: readonly number[];
  /** The earlier summary without its `[Task]` block and the coordination and user-words blocks. */
  readonly previousSummary: string | undefined;
  readonly task: VccTask | undefined;
};

/** The `[Task]` block's text limit; the rest stays readable with `recall #N`. */
export const TASK_CHARS_MAX = 16_000;

/**
 * The task clipped to `TASK_CHARS_MAX`, with a recall pointer for the cut part. Applied once, when
 * the task is read from its entry; a task carried in an earlier summary is already clipped.
 */
export function clipTask(task: VccTask, max = TASK_CHARS_MAX): VccTask {
  if (task.text.length <= max) return task;
  const cut = task.text.length - max;
  return {
    entryId: task.entryId,
    text: `${task.text.slice(0, max)}\n...(${cut} more chars: recall #${task.entryId})`,
  };
}

const TASK_BLOCK = /^\[Task\] \(#(\d+)\)\n([\s\S]*?)\n\[\/Task\]\n*/;

/** `[Task] (#N)` + text + `[/Task]`, the block ./vcc-summary.ts writes first in a summary. */
export function taskBlock(task: VccTask): string {
  return `[Task] (#${task.entryId})\n${task.text}\n[/Task]`;
}

/** An earlier summary's `[Task]` block and the rest of the summary. */
export function splitTask(summary: string): { task: VccTask | undefined; rest: string } {
  const match = TASK_BLOCK.exec(summary);
  if (match === null) return { task: undefined, rest: summary };
  return {
    task: { entryId: Number(match[1]), text: match[2] ?? "" },
    rest: summary.slice(match[0].length),
  };
}

/** The summary text inside a head marker, without Durable's wrapping. */
export function headMarkerSummary(entry: VccEntry): string | undefined {
  if (entry.kind !== CompactionEntry.kind) return undefined;
  const message = entry.model?.[0];
  if (message?.role !== "user") return undefined;
  const text = userText(message);
  const start = text.startsWith(SUMMARY_PREFIX) ? SUMMARY_PREFIX.length : 0;
  const end = text.endsWith(SUMMARY_SUFFIX) ? text.length - SUMMARY_SUFFIX.length : text.length;
  const summary = text.slice(start, end).trim();
  return summary === "" ? undefined : summary;
}

export function vccInput(entries: readonly VccEntry[]): VccInput {
  const messages: Message[] = [];
  const sourceIndices: number[] = [];
  let previousSummary: string | undefined;
  let task: VccTask | undefined;
  // After an earlier summary, the thread's first message is gone from the entries: the task comes
  // from that summary's [Task] block or not at all (an LLM summary states the goal itself).
  const continues = entries[0]?.kind === CompactionEntry.kind;
  entries.forEach((entry, index) => {
    if (index === 0 && entry.kind === CompactionEntry.kind) {
      const earlier = headMarkerSummary(entry);
      if (earlier === undefined) return;
      const split = splitTask(earlier);
      task = split.task;
      const rest = stripCoordination(stripUserWords(split.rest));
      previousSummary = rest.trim() === "" ? undefined : rest;
      return;
    }
    const first = entry.model?.[0];
    if (
      !continues &&
      task === undefined &&
      AUTHORED_KINDS.has(entry.kind) &&
      first?.role === "user"
    )
      task = clipTask({ entryId: entry.id, text: userText(first) });
    for (const message of entry.model ?? []) {
      // Mid-conversation system messages are prompt-section patches, not conversation.
      if (message.role === "system") continue;
      if (message.role === "user" && !AUTHORED_KINDS.has(entry.kind)) {
        const injected: Message & { readonly injected: true } = { ...message, injected: true };
        messages.push(injected);
      } else if (message.role === "user" && isBriefUpdate(userText(message))) {
        // Only the pointer line: the brief is in canopy_context, and its diff would repeat it.
        const head = userText(message).split("\n")[0] ?? "";
        messages.push({ ...message, content: head });
      } else {
        messages.push(message);
      }
      sourceIndices.push(entry.id);
    }
  });
  return { messages, sourceIndices, previousSummary, task };
}
