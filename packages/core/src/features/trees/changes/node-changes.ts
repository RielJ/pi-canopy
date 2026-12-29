/**
 * What one node changed (pi-kit RV-1, RV-3), read from the snapshots of its turns and not from its
 * folder or branch, so it stays the same after the node lands or its worktree is deleted.
 *
 * A file's versions are followed through the turns that changed it. When a turn finds a file in
 * another version than the last one left it in, something else changed it in between (the user, or a
 * branch that landed), and those lines are not the node's.
 */
import { setImmediate } from "node:timers/promises";
import type {
  ChangesScope,
  ChangesTurn,
  FileChange,
  NodeChanges,
} from "@pi-canopy/shared/changes/changes";
import { isSecretPath } from "@/features/files/secret-files";
import type { TreeSnapshot } from "../snapshots/shadow-repo";
import type { Landing, TurnSnapshots } from "../snapshots/turn-snapshots";
import {
  type CommitDiff,
  commitsBetween,
  diffTrees,
  type FileVersion,
  isSameVersion,
  type PathChange,
  readCommits,
  readTexts,
  treesOf,
  type TreeDiff,
} from "./git-objects";
import { createLineHistory } from "./line-history";

/** Past this much text the rest of the files are listed without their lines. */
const MAX_SHOWN_CHARS = 2 * 1024 * 1024;
const SHORT_SHA = 7;

const shortSha = (sha: string): string => sha.slice(0, SHORT_SHA);

/** A part of a turn; the whole turn when nothing landed during it. */
type Part = {
  readonly turn: number;
  readonly diff: TreeDiff;
  /** Made during it, oldest first. */
  readonly commits: readonly CommitDiff[];
};

/** One change of a file, then the commits that hold what the node changed up to here. */
type FileStep = {
  readonly turn: number;
  /** Null when only a commit is new. */
  readonly change: PathChange | null;
  readonly commits: readonly string[];
};

type TurnEnd = {
  readonly end: TreeSnapshot | null;
  readonly recorded: ChangesTurn["recorded"];
};

function endOf(
  turn: TurnSnapshots,
  next: TurnSnapshots | undefined,
  live: TreeSnapshot | undefined,
): TurnEnd {
  const recorded = turn.isPartial ? "partly" : "full";
  if (turn.after !== null) return { end: turn.after, recorded };
  if (turn.isRunning && live !== undefined) return { end: live, recorded };
  // The end was not recorded. The folder as the next turn found it is the closest there is.
  return next === undefined
    ? { end: null, recorded: "not" }
    : { end: next.before, recorded: "partly" };
}

type Span = { readonly from: TreeSnapshot; readonly to: TreeSnapshot };

/**
 * What the node did itself between two snapshots: the parts before, between and after the landings.
 * Canopy lands only in a clean folder, so the folder was exactly the commit at both ends of each.
 */
async function ownSpans(
  gitDir: string,
  { from, to }: Span,
  landings: readonly Landing[],
): Promise<Span[]> {
  if (landings.length === 0 || from.head === to.head) return [{ from, to }];
  const commits = await commitsBetween(gitDir, { from: from.head, to: to.head });
  const during = landings.filter((landing) => commits.has(landing.to));
  const trees = await treesOf(
    gitDir,
    during.flatMap((landing) => [landing.from, landing.to]),
  );
  const spans: Span[] = [];
  let start = from;
  for (const landing of during) {
    const before = trees.get(landing.from);
    const after = trees.get(landing.to);
    if (before === undefined || after === undefined) continue;
    spans.push({ from: start, to: { tree: before, head: landing.from } });
    start = { tree: after, head: landing.to };
  }
  return [...spans, { from: start, to }];
}

/** The steps of `path` that the scope shows, and the later ones, which tell what is outdated. */
function stepsOf(path: string, parts: readonly Part[], scope: ChangesScope): FileStep[] {
  const ofPart = ({ turn, diff, commits }: Part): FileStep[] => {
    const change = diff.get(path) ?? null;
    const own = commits.filter((commit) => commit.diff.has(path)).map(({ sha }) => sha);
    return change === null && own.length === 0 ? [] : [{ turn, change, commits: own }];
  };
  if (scope.kind === "all") return parts.flatMap(ofPart);
  if (scope.kind === "turn") return parts.filter(({ turn }) => turn >= scope.turn).flatMap(ofPart);
  const at = parts.findIndex(({ commits }) => commits.some(({ sha }) => isNamed(sha, scope)));
  const part = parts[at];
  if (part === undefined) return [];
  const from = part.commits.findIndex(({ sha }) => isNamed(sha, scope));
  const own = part.commits.slice(from).flatMap(({ sha, diff }): FileStep[] => {
    const change = diff.get(path);
    return change === undefined ? [] : [{ turn: part.turn, change, commits: [sha] }];
  });
  const atEnd = part.diff.get(path)?.after;
  const last = own.at(-1)?.change?.after ?? null;
  const rest: FileStep[] =
    atEnd === undefined || isSameVersion(last, atEnd)
      ? []
      : [{ turn: part.turn, change: { before: last, after: atEnd }, commits: [] }];
  return [...own, ...rest, ...parts.slice(at + 1).flatMap(ofPart)];
}

const isNamed = (sha: string, { commit }: { readonly commit: string }): boolean =>
  sha.startsWith(commit);

function pathsIn(parts: readonly Part[], scope: ChangesScope): string[] {
  const diffs = parts.flatMap(({ turn, diff, commits }) => {
    if (scope.kind === "all") return [diff];
    if (scope.kind === "turn") return turn === scope.turn ? [diff] : [];
    return commits.filter(({ sha }) => isNamed(sha, scope)).map((commit) => commit.diff);
  });
  return [...new Set(diffs.flatMap((diff) => [...diff.keys()]))].toSorted();
}

/** The file as the scope found it and left it. Undefined when the scope did not change it. */
function edgesOf(steps: readonly FileStep[], scope: ChangesScope): PathChange | undefined {
  const shown = scope.kind === "turn" ? steps.filter(({ turn }) => turn === scope.turn) : steps;
  const changes = shown.flatMap(({ change }) => (change === null ? [] : [change]));
  const [first] = changes;
  const last = scope.kind === "commit" ? first : changes.at(-1);
  if (first === undefined || last === undefined) return undefined;
  return { before: first.before, after: last.after };
}

function changeOf({ before, after }: PathChange): FileChange["change"] | null {
  if (before === null) return after === null ? null : "added";
  return after === null ? "deleted" : "modified";
}

/** The file's hunks; undefined when one of its versions cannot be shown as text. */
function hunksOf(
  steps: readonly FileStep[],
  scope: ChangesScope,
  texts: ReadonlyMap<string, readonly string[]>,
): FileChange["hunks"] | undefined {
  const linesAt = (version: FileVersion): readonly string[] | undefined =>
    version === null ? [] : texts.get(version.sha);
  const start = steps.find(({ change }) => change !== null)?.change?.before ?? null;
  const first = linesAt(start);
  if (first === undefined) return undefined;
  const history = createLineHistory(first);
  let version = start;
  for (const { turn, change, commits } of steps) {
    if (change !== null) {
      const before = linesAt(change.before);
      const after = linesAt(change.after);
      if (before === undefined || after === undefined) return undefined;
      if (!isSameVersion(version, change.before)) history.step(null, before);
      history.step(turn, after);
      version = change.after;
    }
    for (const sha of commits) history.committed(shortSha(sha));
  }
  if (scope.kind === "all") return history.allTurns();
  return scope.kind === "turn" ? history.oneTurn(scope.turn) : history.firstStep();
}

export async function readNodeChanges({
  gitDir,
  recorded,
  landings,
  live,
  scope,
}: {
  readonly gitDir: string;
  readonly recorded: readonly TurnSnapshots[];
  /** Oldest first. What they brought is not the node's own. */
  readonly landings: readonly Landing[];
  /** The folder now, when the last turn still runs. */
  readonly live: TreeSnapshot | undefined;
  readonly scope: ChangesScope;
}): Promise<NodeChanges> {
  const ends = recorded.map((turn, at) => ({ turn, ...endOf(turn, recorded[at + 1], live) }));
  const spans = (
    await Promise.all(
      ends.map(async ({ turn, end }) => {
        const own = await ownSpans(gitDir, { from: turn.before, to: end ?? turn.before }, landings);
        return own.map((span) => ({ turn: turn.turn, ...span }));
      }),
    )
  ).flat();
  const diffs = await diffTrees(
    gitDir,
    spans.map(({ from, to }) => ({ from: from.tree, to: to.tree })),
  );
  const missing = new Set(spans.filter((_, at) => diffs[at] === undefined).map(({ turn }) => turn));
  const parts = await Promise.all(
    spans.map(async ({ turn, from, to }, at): Promise<Part> => ({
      turn,
      diff: diffs[at] ?? new Map(),
      commits: await readCommits(gitDir, { from: from.head, to: to.head }),
    })),
  );
  const files = pathsIn(parts, scope).flatMap((path) => {
    const steps = stepsOf(path, parts, scope);
    const edges = edgesOf(steps, scope);
    const change = edges === undefined ? null : changeOf(edges);
    if (edges === undefined || change === null) return [];
    return [{ path, steps, edges, change, isSecret: isSecretPath(path) }];
  });
  const texts = await readTexts(
    gitDir,
    files
      .filter(({ isSecret }) => !isSecret)
      .flatMap(({ steps }) =>
        steps.flatMap(({ change }) => (change === null ? [] : [change.before, change.after])),
      ),
  );
  const shown: FileChange[] = [];
  let chars = 0;
  for (const { path, steps, edges, change, isSecret } of files) {
    const isLeftOut = isSecret || chars > MAX_SHOWN_CHARS;
    const hunks = isLeftOut ? undefined : hunksOf(steps, scope, texts);
    const isUndone =
      change === "modified" &&
      (hunks === undefined || edges.before?.mode !== edges.after?.mode
        ? isSameVersion(edges.before, edges.after)
        : hunks.length === 0);
    if (!isUndone) shown.push({ path, change, hunks: hunks ?? [] });
    for (const { lines } of hunks ?? []) {
      for (const { text } of lines) chars += text.length + 1;
    }
    // A long list of files must not hold up the server.
    await setImmediate();
  }
  return {
    turns: ends.map(({ turn, recorded: state }) => ({
      turn: turn.turn,
      recorded: missing.has(turn.turn) ? "not" : state,
    })),
    commits: parts.flatMap(({ commits }) => commits.map(({ sha }) => shortSha(sha))),
    files: shown,
  };
}
