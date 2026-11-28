import { z } from "zod";
import { GateRecordSchema } from "../gate/gate";
import {
  ContractSchema,
  DecisionSchema,
  JOURNAL_PATHS_MAX,
  JOURNAL_TEXT_MAX,
  type Note,
  NoteSchema,
} from "./journal";

/**
 * `finish()` (tree workflow K1a): a Build node ends its work with its structured note. The model
 * writes the parts only it knows; the server fills in the files from the worktree diff and stores
 * the note in the tree journal and as the node's summary.
 */
export const FINISH_TOOL_NAME = "finish";

const Text = z.string().trim().min(1).max(JOURNAL_TEXT_MAX);

export const FinishArgsSchema = z.strictObject({
  summary: Text.describe("What you built, in one or two sentences."),
  contracts: z
    .array(ContractSchema.omit({ version: true }))
    .max(20)
    .default([])
    .describe("Interfaces other nodes may use: name, the file that defines it, and its signature."),
  decisions: z
    .array(DecisionSchema)
    .max(20)
    .default([])
    .describe("Choices you made that other nodes should know, each with its reason."),
  gaps: z
    .array(Text)
    .max(20)
    .default([])
    .describe("Known gaps and TODOs you left. Empty when nothing is left."),
  verify: Text.describe("How to check the work: the commands to run, or what to look at."),
});
export type FinishArgs = z.infer<typeof FinishArgsSchema>;

/** `finish` result `details`: the note as stored in the journal. */
export const FinishResultSchema = z.strictObject({
  note: NoteSchema,
  /** K4: the code gate, when the node came from a plan. */
  gate: GateRecordSchema.optional(),
});
export type FinishResult = z.infer<typeof FinishResultSchema>;

/** A path is owned when it equals an owned path or sits under one. Paths are repo-relative. */
export function outsideOwns(files: readonly string[], owns: readonly string[]): string[] {
  return files.filter((file) => !owns.some((own) => file === own || file.startsWith(`${own}/`)));
}

/**
 * The note from the model's arguments and the server's diff. `owns` undefined means the node has
 * no plan entry (a hand-made thread), so nothing counts as outside it.
 */
export function noteFrom(input: {
  readonly args: FinishArgs;
  readonly filesChanged: readonly string[];
  readonly owns: readonly string[] | undefined;
}): Note {
  const { args, owns } = input;
  const filesChanged = [...input.filesChanged].sort();
  const outside = owns === undefined ? [] : outsideOwns(filesChanged, owns);
  // A bigger diff is summarized by its first paths (the journal caps every path list).
  return NoteSchema.parse({
    summary: args.summary,
    filesChanged: filesChanged.slice(0, JOURNAL_PATHS_MAX),
    filesOutsideOwns: outside.slice(0, JOURNAL_PATHS_MAX),
    contracts: args.contracts.map((contract) => ({ ...contract, version: 1 })),
    decisions: args.decisions,
    gaps: args.gaps,
    verify: args.verify,
  });
}

/** The note as the node's summary text, which handoffs and roll-ups already read. */
/**
 * The gaps listed in a summary that `noteSummaryText` wrote, for the tree-done facts (K7). A
 * summary written any other way has none.
 */
export function noteGaps(summary: string): string[] {
  const lines = summary.split("\n");
  const start = lines.indexOf("Gaps:");
  if (start === -1) return [];
  const gaps: string[] = [];
  for (const line of lines.slice(start + 1)) {
    if (!line.startsWith("- ")) break;
    gaps.push(line.slice(2));
  }
  return gaps;
}

export function noteSummaryText(note: Note): string {
  const lines = [note.summary];
  const section = (title: string, items: readonly string[]) => {
    if (items.length === 0) return;
    lines.push("", `${title}:`, ...items.map((item) => `- ${item}`));
  };
  section(
    "Contracts",
    note.contracts.map((c) => `${c.name} in ${c.path}: ${c.signature}`),
  );
  section(
    "Decisions",
    note.decisions.map((d) => `${d.decision} (${d.reason})`),
  );
  section("Gaps", note.gaps);
  section("Changed outside owned paths", note.filesOutsideOwns);
  lines.push("", `Verify: ${note.verify}`);
  return lines.join("\n");
}
