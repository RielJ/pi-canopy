/**
 * The synthesis input a parent gets when its fork group settles (server `synthesisText`, W6.4).
 *
 * Stopgap detection: the server submits it with `requestId = synth:<groupId>`, but Durable keeps
 * the request id on the submission, not on the transcript entry, so the web sees only the text.
 * Until the entry carries a marker, the `[Fork settled]` prefix identifies it.
 */
const SYNTHESIS_PREFIX = "[Fork settled]";

export type SynthesisOutcome = "done" | "dropped" | "deleted";

export type SynthesisBranch = {
  readonly title: string;
  readonly outcome: SynthesisOutcome;
  /** First line of the summary (done) or the drop reason (dropped); "" when there is none. */
  readonly detail: string;
};

/** The closing instruction the server appends after the last branch section. */
const CLOSING = /\n\nSynthesize these results for the user:[\s\S]*$/;
const SECTION_HEAD = /^### (.+): (done|dropped|deleted)(?: \((.*)\))?$/;

/** The branches of a synthesis input, or undefined when `text` is not one. */
export function parseSynthesis(text: string): SynthesisBranch[] | undefined {
  if (!text.startsWith(SYNTHESIS_PREFIX)) return undefined;
  const body = text.replace(CLOSING, "");
  const sections = body.split(/\n\n(?=### )/).slice(1);
  return sections.flatMap((section) => {
    const [head = "", ...rest] = section.split("\n");
    const match = SECTION_HEAD.exec(head);
    if (match === null) return [];
    const [, title = "", word = "", reason] = match;
    const outcome = OUTCOMES[word];
    if (outcome === undefined) return [];
    return [{ title, outcome, detail: detailOf(outcome, rest.join("\n"), reason) }];
  });
}

const OUTCOMES: Readonly<Record<string, SynthesisOutcome>> = {
  done: "done",
  dropped: "dropped",
  deleted: "deleted",
};

function detailOf(outcome: SynthesisOutcome, summary: string, reason: string | undefined): string {
  switch (outcome) {
    case "done":
      return firstLine(summary);
    case "dropped":
      return reason ?? "";
    case "deleted":
      return "";
    default: {
      const exhaustive: never = outcome;
      return exhaustive;
    }
  }
}

function firstLine(summary: string): string {
  const line = summary.split("\n").find((each) => each.trim() !== "") ?? "";
  const plain = line
    .replace(/^\s*(?:#+|[-*]|\d+\.)\s+/, "")
    .replaceAll(/[*_`]/g, "")
    .trim();
  return plain === "(no summary)" ? "" : plain;
}
