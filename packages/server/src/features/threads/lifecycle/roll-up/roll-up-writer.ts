/**
 * Tree workflow K6: the roll-up the server writes for a sub-head whose children all passed, from
 * their notes, with no model call: each child's title, the first sentence of its summary, its file
 * count, decisions and gaps.
 */
import type { AreaReview } from "@pi-canopy/shared/gate/gate";
import type { Note } from "@pi-canopy/shared/journal/journal";

export type RollUpChild = {
  readonly title: string;
  readonly outcome: "done" | "dropped";
  /** The child's `finish` note; undefined for a child without one (a rolled-up sub-head). */
  readonly note: Note | undefined;
  /** The child's summary, used when it has no note. */
  readonly summary: string | null;
  readonly dropReason: string | null;
};

const MAX_SENTENCE = 240;

/** The first sentence (or line) of `text`, cut to `MAX_SENTENCE` characters. */
export function firstSentence(text: string): string {
  const line = text.trim().split("\n")[0] ?? "";
  const match = /^.*?[.!?](?=\s|$)/.exec(line);
  const sentence = (match?.[0] ?? line).trim();
  return sentence.length <= MAX_SENTENCE ? sentence : `${sentence.slice(0, MAX_SENTENCE - 1)}…`;
}

function childLines(child: RollUpChild): string[] {
  if (child.outcome === "dropped") {
    return [
      `- ${child.title}: dropped${child.dropReason === null ? "" : ` (${child.dropReason})`}.`,
    ];
  }
  const note = child.note;
  if (note === undefined) {
    return [`- ${child.title}: ${firstSentence(child.summary ?? "done")}`];
  }
  const files = note.filesChanged.length;
  const lines = [
    `- ${child.title}: ${firstSentence(note.summary)} ${files} ${files === 1 ? "file" : "files"} changed.`,
  ];
  for (const decision of note.decisions) {
    lines.push(`  - Decision: ${decision.decision} (${decision.reason})`);
  }
  for (const gap of note.gaps) lines.push(`  - Gap: ${gap}`);
  if (note.filesOutsideOwns.length > 0) {
    lines.push(`  - Changed outside its paths: ${note.filesOutsideOwns.join(", ")}`);
  }
  return lines;
}

/** The roll-up summary of sub-head `title` over `children`, in their order. */
export function serverRollUpText(input: {
  readonly title: string;
  readonly children: readonly RollUpChild[];
  /** K8b: the area review, when one ran. */
  readonly review?: AreaReview | undefined;
}): string {
  const done = input.children.filter((child) => child.outcome === "done").length;
  const count = `${input.children.length} ${input.children.length === 1 ? "node" : "nodes"}`;
  // FR-SH4: a sub-head whose children were all removed ran no gate; say so instead.
  const outcome =
    done === 0
      ? `all ${count} dropped, nothing landed`
      : `${done} of ${count} done, every code gate passed`;
  const head = `${input.title}: ${outcome}. Written by the server from the nodes' notes.`;
  return [head, ...reviewLines(input.review), "", ...input.children.flatMap(childLines)].join("\n");
}

function reviewLines(review: AreaReview | undefined): string[] {
  switch (review?.verdict) {
    case undefined:
    case "reopen":
      return [];
    case "approve":
      return ["An area reviewer checked that the pieces fit and approved them."];
    case "error":
      return [
        `The area review did not run (${review.feedback.split("\n")[0]}). Judge the fit yourself.`,
      ];
  }
}
