/**
 * The user's own words that a compaction summarized away, put back after the pi-vcc summary.
 *
 * Two parts. The user's latest messages, verbatim, up to `RECENT_CHARS_MAX`: pi-vcc's
 * "User Messages" section cuts each one to a line, and a node that loses the exact wording of its
 * newest instructions guesses (thread 5772). Then, for the older messages, pi's standing-rules block.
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
import { BRIEF_UPDATE_PREFIX } from "@/features/threads/tree-edit/brief-change";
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

/**
 * Authored messages among `entries` with an id below `before`, oldest first. A brief update
 * (`[Brief updated by …]`) is the server's: the coordination block keeps its pointer line, and the
 * brief itself is in `canopy_context`, so its diff is left out here.
 */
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
    if (text.trim() !== "" && !text.startsWith(BRIEF_UPDATE_PREFIX)) {
      out.push({ entryId: entry.id, text });
    }
  }
  return out.toSorted((a, b) => a.entryId - b.entryId);
}

/**
 * The conversation's raw history, newest first, up to `HISTORY_SCAN_ENTRIES_MAX` entries: every
 * entry up to `maxEntryId`, or all of them, including those earlier compactions replaced. Forks
 * include their parent's entries. `authoredMessages(entries, firstKept)` picks the authored
 * messages a compaction summarizes.
 */
export async function historyEntries(input: {
  readonly api: Pick<HookApi, "entries">;
  readonly maxEntryId?: EntryId | undefined;
  readonly context: Context;
}): Promise<EntryRecord[]> {
  const { api, maxEntryId, context } = input;
  const entries: EntryRecord[] = [];
  let cursor: Parameters<HookApi["entries"]>[2];
  do {
    const page = await api.entries(
      maxEntryId === undefined ? { order: "descending" } : { order: "descending", maxEntryId },
      Math.min(SCAN_PAGE, HISTORY_SCAN_ENTRIES_MAX - entries.length),
      cursor,
      context,
    );
    entries.push(...page.items);
    cursor = page.next;
  } while (cursor !== undefined && entries.length < HISTORY_SCAN_ENTRIES_MAX);
  return entries;
}

/** How many chars of the user's latest messages the block quotes verbatim. */
export const RECENT_CHARS_MAX = 12_000;

/** How many older message ids the block lists for `vcc_recall`. */
const OLDER_IDS_MAX = 30;

/** First line of the verbatim part; a line of a pi-vcc summary never begins this way. */
export const RECENT_HEADER =
  "The user's latest messages before this point, verbatim, oldest first. `vcc_recall` with `expand: [N]` reads any message by its #N.";

/** Where the block starts in a summary; a line of the earlier summary never begins this way. */
const MARKERS = [STANDING_RULES_HEADER, RECENT_HEADER];

/** The newest messages that fit in `max` chars, oldest first, and the older rest. */
export function splitRecent(
  messages: readonly AuthoredMessage[],
  max = RECENT_CHARS_MAX,
): { readonly recent: AuthoredMessage[]; readonly older: AuthoredMessage[] } {
  let used = 0;
  let index = messages.length;
  while (index > 0) {
    const size = messages[index - 1]!.text.length;
    // The newest message always goes in; `recentBlock` cuts it if it alone is over `max`.
    if (index < messages.length && used + size > max) break;
    used += size;
    index -= 1;
  }
  return { recent: messages.slice(index), older: messages.slice(0, index) };
}

function quoted(message: AuthoredMessage, max: number): string {
  if (message.text.length <= max) return message.text;
  const cut = message.text.length - max;
  return `${message.text.slice(0, max)}\n…(${cut} more chars; \`vcc_recall\` with \`expand: [${message.entryId}]\` reads it all)`;
}

function recentBlock(
  recent: readonly AuthoredMessage[],
  older: readonly AuthoredMessage[],
  max: number,
): string {
  if (recent.length === 0) return "";
  const lines = [RECENT_HEADER];
  if (older.length > 0) {
    const shown = older.slice(-OLDER_IDS_MAX).map((message) => `#${message.entryId}`);
    const more = older.length - shown.length;
    lines.push(
      `Older messages, not quoted: ${more > 0 ? `${more} more, then ` : ""}${shown.join(", ")}.`,
    );
  }
  for (const message of recent) {
    lines.push("", `#${message.entryId} [user]`, quoted(message, max));
  }
  return lines.join("\n");
}

/**
 * The block that follows the summary, or "" when it has nothing: standing rules from the older
 * messages, then the latest messages verbatim. `taskEntryId` is the message the
 * summary's `[Task]` block already quotes in full; it is left out.
 */
export type UserWords = {
  readonly authored: readonly AuthoredMessage[];
  readonly taskEntryId: number | undefined;
  /** Default `RECENT_CHARS_MAX`. */
  readonly recentCharsMax?: number | undefined;
};

export function userWordsBlock(input: UserWords): string {
  const messages = input.authored.filter((message) => message.entryId !== input.taskEntryId);
  const max = input.recentCharsMax ?? RECENT_CHARS_MAX;
  const { recent, older } = splitRecent(messages, max);
  // Rules come only from messages the verbatim part leaves out, so none is quoted twice.
  const rules = standingRules(older.map((message) => message.text))?.text.trimEnd() ?? "";
  return [rules, recentBlock(recent, older, max)].filter((part) => part !== "").join("\n\n");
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
