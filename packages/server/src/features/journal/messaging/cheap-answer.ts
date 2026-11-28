/**
 * Tree workflow C5b: the cheap pass of an ask between nodes (plan section 2, "Talking to other
 * nodes"). Before a question wakes its recipient:
 *
 * 1. {@link searchRecords} runs a plain text and path search over the recipient's journal records
 *    (its note, decisions, contracts and commits). No model call.
 * 2. Only when that finds something does one model call (no tools, no history) try to answer from
 *    those records, quoting the record it used ({@link cheapAnswerPrompt}, {@link parseCheapReply}).
 * 3. Otherwise, or when the model cannot answer, the question goes to the recipient.
 *
 * `escalate: true` on the ask skips both steps.
 */
import type { JournalEntry, JournalEntryType } from "@pi-canopy/shared/journal/journal";
import { entryPaths, entryText } from "@pi-canopy/shared/journal/recall";
import { z } from "zod";

/** The record types the search reads: what a node built and decided, never chat. */
export const RECORD_TYPES = [
  "note",
  "decision",
  "contract",
  "commit",
] as const satisfies readonly JournalEntryType[];

/** Records the model sees at most. */
export const CHEAP_RECORDS_MAX = 6;

/** One record the cheap model may quote, by its journal entry id. */
export type CheapRecord = { readonly id: string; readonly text: string };

export type CheapAnswerInput = {
  /** The recipient: the model runs on its model. */
  readonly threadId: string;
  readonly recipientTitle: string;
  readonly question: string;
  readonly records: readonly CheapRecord[];
};

export type CheapVerdict =
  | { readonly kind: "answer"; readonly text: string; readonly source: string }
  | { readonly kind: "unknown" };

/** One model call. Rejects on a model error; the ask then goes to the recipient. Injectable for tests. */
export type CheapAnswer = (input: CheapAnswerInput) => Promise<CheapVerdict>;

/** Common words that would match any record. */
const STOP_WORDS = new Set(
  (
    "the and for are but not you your yours with this that these those from into onto what which " +
    "when where who whom why how does did done doing have has had was were will would should " +
    "could can may might must shall about there their them they then than its it's our out over " +
    "under any all some each use used uses using make made get got set new old one two also only " +
    "just like need needs want wants file files code thing things there here way"
  ).split(" "),
);

/** The words and paths of a question worth searching for. */
export function searchTerms(question: string): { words: string[]; paths: string[] } {
  const tokens = question.toLowerCase().match(/[a-z0-9_./@-]+/g) ?? [];
  const words = new Set<string>();
  const paths = new Set<string>();
  for (const raw of tokens) {
    const token = raw.replace(/^[./-]+|[./-]+$/g, "");
    if (token.length === 0) continue;
    if (token.includes("/") || /\.[a-z]{1,5}$/.test(token)) paths.add(token);
    for (const part of token.split(/[./@-]+/)) {
      if (part.length >= 3 && !STOP_WORDS.has(part) && !/^\d+$/.test(part)) words.add(part);
    }
  }
  return { words: [...words], paths: [...paths] };
}

function pathHit(entryPath: string, wanted: string): boolean {
  const lower = entryPath.toLowerCase();
  return lower === wanted || lower.endsWith(`/${wanted}`) || lower.startsWith(`${wanted}/`);
}

/**
 * The recipient's records that could answer `question`, best first: a record naming a path from
 * the question, or one that contains at least two of its words (one when the question has one).
 */
export function searchRecords(entries: readonly JournalEntry[], question: string): JournalEntry[] {
  const { words, paths } = searchTerms(question);
  const needed = Math.min(2, words.length);
  const scored: { entry: JournalEntry; score: number }[] = [];
  for (const entry of entries) {
    if (!(RECORD_TYPES as readonly string[]).includes(entry.type)) continue;
    const entryPathList = entryPaths(entry);
    const pathScore = paths.some((wanted) => entryPathList.some((p) => pathHit(p, wanted))) ? 2 : 0;
    const haystack = `${entryText(entry)}\n${entryPathList.join("\n")}`.toLowerCase();
    const wordScore = words.filter((word) => haystack.includes(word)).length;
    if (pathScore === 0 && (needed === 0 || wordScore < needed)) continue;
    scored.push({ entry, score: pathScore + wordScore });
  }
  return scored
    .toSorted((a, b) => b.score - a.score || b.entry.at - a.entry.at)
    .slice(0, CHEAP_RECORDS_MAX)
    .map(({ entry }) => entry);
}

export const CHEAP_SYSTEM_PROMPT = [
  "You answer one question a coding agent asked about another agent's finished work.",
  "You get only that agent's journal records: notes, decisions, contracts and commits, each with an id.",
  "Answer only from the records. If they do not answer the question fully, say you cannot.",
  'Reply with JSON only: {"answer":"<the answer, at most 4 sentences>","source":"<the id of the record you used>"} or {"answer":null}.',
].join(" ");

/** The user message the cheap model gets. */
export function cheapAnswerPrompt(input: CheapAnswerInput): string {
  const records = input.records.map((record) => `[${record.id}]\n${record.text}`).join("\n\n");
  return [
    `Question to "${input.recipientTitle}":\n${input.question.trim()}`,
    `Records of "${input.recipientTitle}":\n${records}`,
  ].join("\n\n");
}

const ReplySchema = z.object({
  answer: z.string().trim().min(1).max(2_000).nullable(),
  source: z.string().trim().min(1).optional(),
});

/**
 * The verdict in a model reply. An answer must quote one of `records` by id; anything else (no
 * JSON, a null answer, an unknown source) is `unknown`, so the question goes to the recipient.
 */
export function parseCheapReply(reply: string, records: readonly CheapRecord[]): CheapVerdict {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start === -1 || end <= start) return { kind: "unknown" };
  let json: unknown;
  try {
    json = JSON.parse(reply.slice(start, end + 1));
  } catch {
    return { kind: "unknown" };
  }
  const parsed = ReplySchema.safeParse(json);
  if (!parsed.success || parsed.data.answer === null) return { kind: "unknown" };
  const { answer, source } = parsed.data;
  if (source === undefined || !records.some((record) => record.id === source)) {
    return { kind: "unknown" };
  }
  return { kind: "answer", text: answer, source };
}

/** What the cheap pass stores in the asker's call memo, so a replay makes no second model call. */
export const CheapMemoSchema = z.union([
  z.strictObject({ kind: z.literal("answer"), text: z.string(), source: z.string() }),
  z.strictObject({ kind: z.literal("unknown") }),
]);
export type CheapMemo = z.infer<typeof CheapMemoSchema>;
