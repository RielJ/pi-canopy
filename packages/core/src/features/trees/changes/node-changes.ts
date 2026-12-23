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
import type { TurnSnapshots } from "../snapshots/turn-snapshots";
import {
  type CommitDiff,
  diffTrees,
  type FileVersion,
  isSameVersion,
  type PathChange,
  readCommits,
  readTexts,
  type TreeDiff,
} from "./git-objects";
import { createLineHistory } from "./line-history";

/** Past this much text the rest of the files are listed without their lines. */
const MAX_SHOWN_CHARS = 2 * 1024 * 1024;
const SHORT_SHA = 7;

const shortSha = (sha: string): string => sha.slice(0, SHORT_SHA);

type Turn = {
  readonly turn: number;
  readonly diff: TreeDiff;
  /** Made during the turn, oldest first. */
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

/** The steps of `path` that the scope shows, and the later ones, which tell what is outdated. */
function stepsOf(path: string, turns: readonly Turn[], scope: ChangesScope): FileStep[] {
  const ofTurn = ({ turn, diff, commits }: Turn): FileStep[] => {
    const change = diff.get(path) ?? null;
    const own = commits.filter((commit) => commit.diff.has(path)).map(({ sha }) => sha);
    return change === null && own.length === 0 ? [] : [{ turn, change, commits: own }];
  };
  if (scope.kind === "all") return turns.flatMap(ofTurn);
  if (scope.kind === "turn") return turns.filter(({ turn }) => turn >= scope.turn).flatMap(ofTurn);
  const at = turns.findIndex(({ commits }) => commits.some(({ sha }) => isNamed(sha, scope)));
  const inTurn = turns[at];
  if (inTurn === undefined) return [];
  const from = inTurn.commits.findIndex(({ sha }) => isNamed(sha, scope));
  const own = inTurn.commits.slice(from).flatMap(({ sha, diff }): FileStep[] => {
    const change = diff.get(path);
    return change === undefined ? [] : [{ turn: inTurn.turn, change, commits: [sha] }];
  });
  const atEnd = inTurn.diff.get(path)?.after;
  const last = own.at(-1)?.change?.after ?? null;
  const rest: FileStep[] =
    atEnd === undefined || isSameVersion(last, atEnd)
      ? []
      : [{ turn: inTurn.turn, change: { before: last, after: atEnd }, commits: [] }];
  return [...own, ...rest, ...turns.slice(at + 1).flatMap(ofTurn)];
}

const isNamed = (sha: string, { commit }: { readonly commit: string }): boolean =>
  sha.startsWith(commit);

function pathsIn(turns: readonly Turn[], scope: ChangesScope): string[] {
  const diffs = turns.flatMap(({ turn, diff, commits }) => {
    if (scope.kind === "all") return [diff];
    if (scope.kind === "turn") return turn === scope.turn ? [diff] : [];
    return commits.filter(({ sha }) => isNamed(sha, scope)).map((commit) => commit.diff);
  });
  return [...new Set(diffs.flatMap((diff) => [...diff.keys()]))].toSorted();
}

/** The file as the scope found it and left it. Undefined when the scope did not change it. */
function edgesOf(steps: readonly FileStep[], scope: ChangesScope): PathChange | undefined {
  const changes = steps.flatMap(({ change }) => (change === null ? [] : [change]));
  const [first] = changes;
  const last = scope.kind === "all" ? changes.at(-1) : first;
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
  const shown = scope.kind === "all" ? null : steps[0]?.turn;
  return shown === null || shown === undefined ? history.allTurns() : history.oneTurn(shown);
}

export async function readNodeChanges({
  gitDir,
  recorded,
  live,
  scope,
}: {
  readonly gitDir: string;
  readonly recorded: readonly TurnSnapshots[];
  /** The folder now, when the last turn still runs. */
  readonly live: TreeSnapshot | undefined;
  readonly scope: ChangesScope;
}): Promise<NodeChanges> {
  const ends = recorded.map((turn, at) => ({ turn, ...endOf(turn, recorded[at + 1], live) }));
  const diffs = await diffTrees(
    gitDir,
    ends.map(({ turn, end }) => ({ from: turn.before.tree, to: (end ?? turn.before).tree })),
  );
  const turns = await Promise.all(
    ends.map(async ({ turn, end }, at): Promise<Turn> => {
      const heads = { from: turn.before.head, to: (end ?? turn.before).head };
      return {
        turn: turn.turn,
        diff: diffs[at] ?? new Map(),
        commits: await readCommits(gitDir, heads),
      };
    }),
  );
  const files = pathsIn(turns, scope).flatMap((path) => {
    const steps = stepsOf(path, turns, scope);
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
    turns: ends.map(({ turn, recorded: state }, at) => ({
      turn: turn.turn,
      recorded: diffs[at] === undefined ? "not" : state,
    })),
    commits: turns.flatMap(({ commits }) => commits.map(({ sha }) => shortSha(sha))),
    files: shown,
  };
}
