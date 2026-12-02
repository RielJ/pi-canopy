/**
 * Tree workflow K8: a cheap fresh-context review of a Build node's `acceptManual` bars, run by
 * `finish` once the node's `accept` commands pass. One model call with no tools and no history:
 * the node's brief, its note, the bars, and its diff cut per file. The reply is a JSON verdict.
 *
 * A bar marked `needsYou` never goes to the reviewer; the node pings you about it instead.
 */
import type { Models } from "@earendil-works/pi-ai";
import type { AcceptManual } from "@pi-canopy/shared/threads/accept";
import type { ModelRef } from "@pi-canopy/shared/threads/run-settings";
import type { GateRecord, ReviewRecord } from "@pi-canopy/shared/gate/gate";
import { MAX_REOPENS } from "@pi-canopy/shared/threads/thread-doc";
import { z } from "zod";

/** The most diff lines the review sends per file, and in total. */
export const REVIEW_LINES_PER_FILE = 120;
export const REVIEW_LINES_TOTAL = 1_500;
/** The most characters the review sends per diff line: a minified file is one huge line. */
export const REVIEW_LINE_CHARS = 400;
/**
 * The most cut files named once the total runs out (~15 tokens each). 30 hid 5868's
 * `plan-page.tsx` from a reviewer that then could not tell it had changed.
 */
const CUT_FILES_NAMED = 150;
const REVIEW_MAX_TOKENS = 1_024;

export type ReviewInput = {
  readonly threadId: string;
  readonly brief: string;
  readonly note: string;
  readonly bars: readonly string[];
  readonly diff: string;
};

export type ReviewVerdict =
  | { readonly verdict: "approve" }
  | { readonly verdict: "fix"; readonly feedback: string };

/** Runs one review. Rejects on a model error or an unreadable reply. Injectable for tests. */
export type ReviewManual = (input: ReviewInput) => Promise<ReviewVerdict>;

export const REVIEW_SYSTEM_PROMPT = [
  "You review one finished coding task against acceptance bars no command can check.",
  "You get the task's brief, the builder's note, the bars, and the diff (long files are cut).",
  "Judge only the bars. Approve when each bar is met by the diff. Do not ask for extra work.",
  'Reply with JSON only: {"verdict":"approve"} or {"verdict":"fix","feedback":"<which bar is unmet and what to change, at most 3 sentences>"}.',
].join(" ");

const ReplySchema = z.discriminatedUnion("verdict", [
  z.object({ verdict: z.literal("approve") }),
  z.object({ verdict: z.literal("fix"), feedback: z.string().trim().min(1).max(2_000) }),
]);

/** The verdict in a model reply: the outermost JSON object in it. Throws when there is none. */
export function parseReviewReply(reply: string): ReviewVerdict {
  return replyJson(reply, ReplySchema);
}

/**
 * `diff` (unified, many files) cut to `perFile` lines per file, `total` lines overall and
 * {@link REVIEW_LINE_CHARS} per line. Files past the total are named, so the reviewer knows them.
 */
export function cutDiff(
  diff: string,
  perFile = REVIEW_LINES_PER_FILE,
  total = REVIEW_LINES_TOTAL,
): string {
  const files = diff.split(/^(?=diff --git )/m).filter((part) => part.trim() !== "");
  const out: string[] = [];
  let used = 0;
  for (const [index, file] of files.entries()) {
    const lines = file.replace(/\n$/, "").split("\n");
    const room = Math.min(perFile, total - used);
    if (room <= 0) {
      out.push(cutFilesNote(files.slice(index)));
      break;
    }
    const kept = lines.slice(0, room).map(cutLine);
    used += kept.length;
    if (lines.length > kept.length) kept.push(`[${lines.length - kept.length} more lines cut]`);
    out.push(kept.join("\n"));
  }
  return out.join("\n");
}

function cutLine(line: string): string {
  if (line.length <= REVIEW_LINE_CHARS) return line;
  return `${line.slice(0, REVIEW_LINE_CHARS)} [${line.length - REVIEW_LINE_CHARS} more characters cut]`;
}

function cutFilesNote(files: readonly string[]): string {
  const names = files
    .slice(0, CUT_FILES_NAMED)
    .map((file) => /^diff --git a\/(.+?) b\//.exec(file)?.[1] ?? "?");
  const more = files.length - names.length;
  return `[${files.length} more files cut: ${names.join(", ")}${more > 0 ? `, and ${more} more` : ""}]`;
}

/** The user message the reviewer gets. */
export function reviewRequestText(input: ReviewInput): string {
  return [
    `Brief:\n${input.brief.trim() === "" ? "(none)" : input.brief.trim()}`,
    `Builder's note:\n${input.note.trim()}`,
    `Bars to judge:\n${input.bars.map((bar, i) => `${i + 1}. ${bar}`).join("\n")}`,
    `Diff:\n${input.diff.trim() === "" ? "(no changes)" : input.diff}`,
  ].join("\n\n");
}

/** One review call: `systemPrompt` and `text` to model `ref`, returning the reply's text. */
export async function askReviewer(
  models: Pick<Models, "getModel" | "completeSimple">,
  ref: ModelRef,
  systemPrompt: string,
  text: string,
): Promise<string> {
  const model = models.getModel(ref.provider, ref.id);
  if (model === undefined) throw new Error(`no model ${ref.provider}/${ref.id}`);
  const reply = await models.completeSimple(
    model,
    { systemPrompt, messages: [{ role: "user", content: text, timestamp: Date.now() }] },
    { maxTokens: REVIEW_MAX_TOKENS },
  );
  if (reply.stopReason === "error" || reply.stopReason === "aborted") {
    throw new Error(reply.errorMessage ?? `model request ${reply.stopReason}`);
  }
  return reply.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
}

/**
 * The outermost JSON object in a model reply, parsed by `schema`. Throws when there is none or it
 * does not match: callers turn the throw into an `error` verdict.
 */
export function replyJson<T>(reply: string, schema: z.ZodType<T>): T {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start === -1 || end <= start) throw new Error("review reply has no JSON object");
  const parsed = schema.safeParse(JSON.parse(reply.slice(start, end + 1)));
  if (!parsed.success) throw new Error(`review reply: ${z.prettifyError(parsed.error)}`);
  return parsed.data;
}

/** The production {@link ReviewManual}: one {@link askReviewer} call on `modelOf(threadId)`. */
export function createModelReviewer(
  models: Pick<Models, "getModel" | "completeSimple">,
  modelOf: (threadId: string) => ModelRef | undefined,
): ReviewManual {
  return async (input) => {
    const ref = modelOf(input.threadId);
    if (ref === undefined) throw new Error(`no model for thread ${input.threadId}`);
    return parseReviewReply(
      await askReviewer(models, ref, REVIEW_SYSTEM_PROMPT, reviewRequestText(input)),
    );
  };
}

/** The bars the reviewer judges, and the ones only you can. */
export function splitBars(bars: readonly AcceptManual[]): {
  readonly reviewable: string[];
  readonly needsYou: string[];
} {
  return {
    reviewable: bars.filter((bar) => bar.needsYou !== true).map((bar) => bar.bar),
    needsYou: bars.filter((bar) => bar.needsYou === true).map((bar) => bar.bar),
  };
}

/**
 * `gate` (which passed its commands) after the review. A `fix` counts as a gate failure against
 * the same budget as a failed command; `error` leaves the gate passed for the parent to judge.
 */
export function withReview(gate: GateRecord, review: ReviewRecord, reopens: number): GateRecord {
  if (review.verdict !== "fix") return { ...gate, review };
  const failures = gate.failures + 1;
  return {
    ...gate,
    result: "fail",
    failures,
    toParent: failures + reopens > MAX_REOPENS,
    failed: [],
    review,
  };
}
