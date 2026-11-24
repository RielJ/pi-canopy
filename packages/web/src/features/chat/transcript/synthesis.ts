/**
 * The synthesis input a parent gets when its fork group settles (server `synthesisText`, W6.4).
 *
 * The server places it as a `canopy.synthesis` entry (`SYNTHESIS_ENTRY_KIND`), so the entry kind
 * identifies it: {@link synthesisBranches}. Entries written before that marker are plain `pi.user`
 * input; for them the `[Fork settled]` prefix is the fallback: {@link parseSynthesis}.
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

/** The branches of a plain user input's text, or undefined when it is not a synthesis. */
export function parseSynthesis(text: string): SynthesisBranch[] | undefined {
  return text.startsWith(SYNTHESIS_PREFIX) ? synthesisBranches(text) : undefined;
}

/** The branches named in a synthesis input's text; sections this client cannot read are skipped. */
export function synthesisBranches(text: string): SynthesisBranch[] {
  const body = text.replace(CLOSING, "");
  const sections = body.split(/\n\n(?=### )/).filter((section) => section.startsWith("### "));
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
