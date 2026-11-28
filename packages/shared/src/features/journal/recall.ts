/**
 * `record_decision` and `tree_recall` (tree workflow C2): the pull side of the tree journal. A node
 * records a decision other nodes should follow, and answers "what did the others decide about X"
 * with one call instead of re-reading files. The search is a plain text and path match: no
 * embeddings, no model call.
 */
import { z } from "zod";
import { DecisionSchema, type JournalEntry, type JournalEntryType, type Note } from "./journal";

export const RECORD_DECISION_TOOL_NAME = "record_decision";
export const TREE_RECALL_TOOL_NAME = "tree_recall";

/** At most this many entries per `tree_recall` result. */
export const TREE_RECALL_MAX = 20;

export const RecordDecisionArgsSchema = DecisionSchema;
export type RecordDecisionArgs = z.infer<typeof RecordDecisionArgsSchema>;

const ENTRY_TYPES = [
  "note",
  "decision",
  "contract",
  "commit",
  "failure",
  "question",
  "answer",
  "send",
  "owner-notice",
  "cross-tree",
] as const satisfies readonly JournalEntryType[];
// Fails to compile when a journal entry type is missing above.
const everyType: [Exclude<JournalEntryType, (typeof ENTRY_TYPES)[number]>] extends [never]
  ? true
  : never = true;
void everyType;

export const TreeRecallArgsSchema = z.strictObject({
  /** Words that must all appear in an entry's text or paths, any case. Empty matches every entry. */
  query: z.string().trim().max(400),
  kinds: z.array(z.enum(ENTRY_TYPES)).max(ENTRY_TYPES.length).optional(),
  /** Keep entries that touch one of these paths: an exact path or a folder prefix. */
  paths: z.array(z.string().trim().min(1).max(400)).max(20).optional(),
});
export type TreeRecallArgs = z.infer<typeof TreeRecallArgsSchema>;

/** Every path an entry names. */
export function entryPaths(entry: JournalEntry): readonly string[] {
  switch (entry.type) {
    case "note":
      return [...entry.note.filesChanged, ...entry.note.contracts.map((c) => c.path)];
    case "contract":
      return [entry.contract.path];
    case "commit":
      return entry.files;
    case "owner-notice":
      return [entry.path];
    case "cross-tree":
      return entry.paths;
    case "decision":
    case "failure":
    case "question":
    case "answer":
    case "send":
      return [];
  }
}

/** A note's text: its summary, contracts, decisions, gaps and how to verify it. */
export function noteText(note: Note): string {
  const lines = [note.summary];
  for (const c of note.contracts) lines.push(`contract ${c.name} (${c.path}): ${c.signature}`);
  for (const d of note.decisions) lines.push(`decided ${d.decision}, because ${d.reason}`);
  for (const gap of note.gaps) lines.push(`gap: ${gap}`);
  lines.push(`verify: ${note.verify}`);
  return lines.join("\n");
}

/** The entry's text, as a node reads it in a `tree_recall` result. */
export function entryText(entry: JournalEntry): string {
  switch (entry.type) {
    case "note":
      return noteText(entry.note);
    case "decision":
      return `${entry.decision}, because ${entry.reason}`;
    case "contract": {
      const c = entry.contract;
      return `${c.name} v${c.version} (${c.path}): ${c.signature}`;
    }
    case "commit":
      return `${entry.sha.slice(0, 7)} ${entry.summary}`;
    case "failure":
      return `${entry.command} failed: ${entry.head}`;
    case "question":
      return `asked (${entry.kind}): ${entry.text}`;
    case "answer":
      return entry.source === undefined ? entry.text : `${entry.text} (from ${entry.source})`;
    case "send":
    case "owner-notice":
    case "cross-tree":
      return entry.text;
  }
}

function touches(entryPath: string, wanted: string): boolean {
  const prefix = wanted.endsWith("/") ? wanted : `${wanted}/`;
  return entryPath === wanted || entryPath.startsWith(prefix);
}

export type RecallMatch = {
  /** Newest first, at most {@link TREE_RECALL_MAX}. */
  readonly entries: readonly JournalEntry[];
  /** How many entries matched before the cap. */
  readonly total: number;
};

/** The entries of `entries` that match `args`, newest first and capped. */
export function matchEntries(entries: readonly JournalEntry[], args: TreeRecallArgs): RecallMatch {
  const terms = args.query
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term.length > 0);
  const kinds = args.kinds === undefined ? undefined : new Set<string>(args.kinds);
  const matched = entries.filter((entry) => {
    if (kinds !== undefined && !kinds.has(entry.type)) return false;
    const paths = entryPaths(entry);
    if (args.paths !== undefined && !paths.some((p) => args.paths?.some((w) => touches(p, w)))) {
      return false;
    }
    if (terms.length === 0) return true;
    const haystack = `${entryText(entry)}\n${paths.join("\n")}`.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
  const newestFirst = matched.toSorted((a, b) => b.at - a.at || b.id.localeCompare(a.id));
  return { entries: newestFirst.slice(0, TREE_RECALL_MAX), total: matched.length };
}

/** One result entry: who, what kind, and its text. */
export function formatEntry(entry: JournalEntry, nodeTitle: (id: string) => string): string {
  const who = entry.nodeId === undefined ? "tree" : nodeTitle(entry.nodeId);
  return `[${entry.type}] ${who}: ${entryText(entry)}`;
}
