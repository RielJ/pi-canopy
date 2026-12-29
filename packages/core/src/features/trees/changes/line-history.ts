/**
 * One file's lines through a node's turns (pi-kit RV-1, RV-4b). Every line that ever was in the
 * file keeps its place, with the step that added it and the step that removed it. The diff of all
 * turns, the diff of one turn, and which later turn changed a line are all read from that.
 */
import type { DiffHunk, DiffLine } from "@pi-canopy/shared/changes/changes";
import { diffArrays } from "diff";

/** Past either limit the file counts as rewritten: a diff blocks the server while it runs. */
const DIFF_LIMITS = { maxEditLength: 4_000, timeout: 200 };
const CONTEXT_LINES = 3;

/** The file from one version to the next. `turn` null: changed by something other than the node. */
type Step = { readonly turn: number | null };

type Line = {
  readonly text: string;
  /** Index of the step that added it; -1 when it was there before the first. */
  readonly born: number;
  bornCommit: string | null;
  died: number | null;
  diedCommit: string | null;
};

export interface LineHistory {
  /** The file as `lines` after `turn`, or after a change that was not the node's (null). */
  step(turn: number | null, lines: readonly string[]): void;
  /** What the node changed so far, and no commit had yet, is in this commit. */
  committed(commit: string): void;
  /** What the node changed across its turns. A line it added and removed again is left out. */
  allTurns(): DiffHunk[];
  oneTurn(turn: number): DiffHunk[];
  /** What the first step changed. */
  firstStep(): DiffHunk[];
}

/** A text's lines. The break at its end does not start another one. */
export function linesOf(text: string): string[] {
  const lines = text.split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

type Shown = DiffLine & {
  /** Which turn and commit a changed line belongs to; null for context. */
  readonly source: { readonly turn: number; readonly commit: string | null } | null;
};

const isSameSource = (a: Shown["source"], b: Shown["source"]): boolean =>
  a?.turn === b?.turn && a?.commit === b?.commit;

/** Changes of one turn and commit with up to three lines around them. No line is in two hunks. */
function hunksOf(shown: readonly Shown[]): DiffHunk[] {
  type Run = { from: number; to: number; readonly source: NonNullable<Shown["source"]> };
  const runs: Run[] = [];
  shown.forEach(({ source }, at) => {
    if (source === null) return;
    const last = runs.at(-1);
    const isNear = last !== undefined && at - last.to <= 2 * CONTEXT_LINES;
    if (isNear && isSameSource(last.source, source)) last.to = at + 1;
    else runs.push({ from: at, to: at + 1, source });
  });
  const hunks: DiffHunk[] = [];
  let next = { old: 1, new: 1 };
  let at = 0;
  const advance = (to: number): void => {
    const passed = shown.slice(at, to);
    next = {
      old: next.old + passed.filter(({ kind }) => kind !== "add").length,
      new: next.new + passed.filter(({ kind }) => kind !== "remove").length,
    };
    at = to;
  };
  runs.forEach((run, index) => {
    const from = Math.max(at, run.from - CONTEXT_LINES);
    const following = runs[index + 1]?.from ?? shown.length;
    const to = Math.min(following, run.to + CONTEXT_LINES);
    advance(from);
    const lines = shown.slice(from, to);
    const start = next;
    advance(to);
    hunks.push({
      ...run.source,
      // As in a unified diff: a side without lines starts at the line before the hunk.
      oldStart: next.old === start.old ? start.old - 1 : start.old,
      newStart: next.new === start.new ? start.new - 1 : start.new,
      lines: lines.map(({ source: _source, ...line }) => line),
    });
  });
  return hunks;
}

export function createLineHistory(first: readonly string[]): LineHistory {
  const steps: Step[] = [];
  const added = (text: string, born: number): Line => ({
    text,
    born,
    bornCommit: null,
    died: null,
    diedCommit: null,
  });
  let lines = first.map((text) => added(text, -1));

  const turnOf = (step: number | null): number | null =>
    step === null ? null : (steps[step]?.turn ?? null);

  /** What the node changed in these steps, both included. */
  const between = (first: number, last: number): DiffHunk[] => {
    const isOwn = (step: number): boolean => step >= first && turnOf(step) !== null;
    return hunksOf(
      lines.flatMap(({ text, born, bornCommit, died, diedCommit }): Shown[] => {
        if (born > last || (died !== null && died < first)) return [];
        if (died !== null && died <= last) {
          const turn = turnOf(died);
          if (turn === null || isOwn(born)) return [];
          return [{ kind: "remove", text, source: { turn, commit: diedCommit } }];
        }
        const later = turnOf(died);
        const changed = later === null ? {} : { changedInTurn: later };
        const turn = isOwn(born) ? turnOf(born) : null;
        return turn === null
          ? [{ kind: "context", text, ...changed, source: null }]
          : [{ kind: "add", text, ...changed, source: { turn, commit: bornCommit } }];
      }),
    );
  };

  return {
    step(turn, after) {
      const step = steps.push({ turn }) - 1;
      const before = lines.filter(({ died }) => died === null).map(({ text }) => text);
      const parts = diffArrays(before, [...after], DIFF_LIMITS) ?? [
        { value: before, removed: true, added: false },
        { value: [...after], removed: false, added: true },
      ];
      const next: Line[] = [];
      let at = 0;
      const passRemoved = (): void => {
        for (let line = lines[at]; line !== undefined && line.died !== null; line = lines[at]) {
          next.push(line);
          at += 1;
        }
      };
      for (const part of parts) {
        for (const text of part.value) {
          passRemoved();
          if (part.added) {
            next.push(added(text, step));
            continue;
          }
          const line = lines[at];
          if (line === undefined) throw new Error("the diff has more lines than the file");
          if (part.removed) line.died = step;
          next.push(line);
          at += 1;
        }
      }
      lines = [...next, ...lines.slice(at)];
    },
    committed(commit) {
      for (const line of lines) {
        if (turnOf(line.born) !== null) line.bornCommit ??= commit;
        if (turnOf(line.died) !== null) line.diedCommit ??= commit;
      }
    },
    allTurns() {
      return hunksOf(
        lines.flatMap(({ text, born, bornCommit, died, diedCommit }): Shown[] => {
          const addedIn = turnOf(born);
          if (died === null) {
            return addedIn === null
              ? [{ kind: "context", text, source: null }]
              : [{ kind: "add", text, source: { turn: addedIn, commit: bornCommit } }];
          }
          const removedIn = turnOf(died);
          if (addedIn !== null || removedIn === null) return [];
          return [{ kind: "remove", text, source: { turn: removedIn, commit: diedCommit } }];
        }),
      );
    },
    oneTurn(turn) {
      const isOfTurn = (step: Step): boolean => step.turn === turn;
      const first = steps.findIndex(isOfTurn);
      return first === -1 ? [] : between(first, steps.findLastIndex(isOfTurn));
    },
    firstStep: () => between(0, 0),
  };
}
