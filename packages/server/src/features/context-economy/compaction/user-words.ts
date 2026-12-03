/**
 * The user's own words that a compaction summarized away, put back after the pi-vcc summary.
 *
 * pi's standing-rules extension (vendored in ../vendor/standing-rules) quotes the rule sentences
 * from every user message before the latest compaction's first kept entry, verbatim, right after
 * the summary. pi reads them from the session branch on each request. Here the compaction hook
 * reads them from the conversation's raw Durable history once per compaction and appends the block
 * to the summary, so the prompt only changes when a compaction does. Recomputing from the source
 * each time means nothing is parsed back out of an earlier summary: `stripUserWords` removes the
 * old block before pi-vcc merges the earlier summary.
 */
import type { Message } from "@earendil-works/pi-ai";
import type { EntryId, EntryRecord, HookApi } from "@earendil-works/pi-durable";
import type { Context } from "@earendil-works/chord/context";
import { HEADER as STANDING_RULES_HEADER, standingRules } from "../vendor/standing-rules/inject";

/**
 * Entry kinds whose user-role text the user wrote, or that states the node's task. Other user-role
 * entries (`canopy.node_message`, `canopy.child_question`, ...) are injected by pi-canopy.
 */
export const AUTHORED_KINDS: ReadonlySet<string> = new Set(["pi.user", "canopy.feature_brief"]);

/** One authored message: its Durable entry id and its text. */
export type AuthoredMessage = { readonly entryId: number; readonly text: string };

/** The fields of an `EntryRecord` the block reads; every `EntryRecord` is one. */
type AuthoredSource = {
  readonly id: number;
  readonly kind: string;
  readonly model?: readonly Message[];
};

/** How many entries the history scan reads at most, newest first; older ones are left out. */
export const HISTORY_SCAN_ENTRIES_MAX = 65_536;

/** Page size of the history scan. */
const SCAN_PAGE = 1_000;

export function userText(message: Extract<Message, { role: "user" }>): string {
  return typeof message.content === "string"
    ? message.content
    : message.content.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n");
}

/** Authored messages among `entries` with an id below `before`, oldest first. */
export function authoredMessages(
  entries: readonly AuthoredSource[],
  before: number,
): AuthoredMessage[] {
  const out: AuthoredMessage[] = [];
  for (const entry of entries) {
    if (entry.id >= before || !AUTHORED_KINDS.has(entry.kind)) continue;
    const first = entry.model?.[0];
    if (first?.role !== "user") continue;
    const text = userText(first);
    if (text.trim() !== "") out.push({ entryId: entry.id, text });
  }
  return out.toSorted((a, b) => a.entryId - b.entryId);
}

/**
 * The authored messages a compaction summarizes: every one before `firstKept` in the
 * conversation's raw history, including those earlier compactions already replaced.
 */
export async function summarizedAuthored(input: {
  readonly api: Pick<HookApi, "entries">;
  readonly firstKept: EntryId;
  readonly context: Context;
}): Promise<AuthoredMessage[]> {
  const { api, firstKept, context } = input;
  const entries: EntryRecord[] = [];
  let cursor: Parameters<HookApi["entries"]>[2];
  do {
    const page = await api.entries(
      { order: "descending", maxEntryId: firstKept },
      Math.min(SCAN_PAGE, HISTORY_SCAN_ENTRIES_MAX - entries.length),
      cursor,
      context,
    );
    entries.push(...page.items);
    cursor = page.next;
  } while (cursor !== undefined && entries.length < HISTORY_SCAN_ENTRIES_MAX);
  return authoredMessages(entries, firstKept);
}

/** Where the block starts in a summary; a line of the earlier summary never begins this way. */
const MARKERS = [STANDING_RULES_HEADER];

/**
 * The block that follows the summary, or "" when it has nothing. `taskEntryId` is the message the
 * summary's `[Task]` block already quotes in full; it is left out.
 */
export function userWordsBlock(input: {
  readonly authored: readonly AuthoredMessage[];
  readonly taskEntryId: number | undefined;
}): string {
  const texts = input.authored
    .filter((message) => message.entryId !== input.taskEntryId)
    .map((message) => message.text);
  return standingRules(texts)?.text ?? "";
}

/** `summary` followed by the block, separated by a blank line. */
export function withUserWords(summary: string, block: string): string {
  return block === "" ? summary : `${summary}\n\n${block}`;
}

/** An earlier summary without the block `withUserWords` appended. */
export function stripUserWords(summary: string): string {
  let cut = summary.length;
  for (const marker of MARKERS) {
    const at = summary.indexOf(`\n\n${marker}`);
    if (at >= 0 && at < cut) cut = at;
  }
  return summary.slice(0, cut);
}
