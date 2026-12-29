/** Reads what differs between git trees, and the text of files, from a repository's objects. */
import { runGit } from "@/lib/git/run-git";
import { linesOf } from "./line-history";

/** A larger file is not shown. */
const MAX_FILE_BYTES = 512 * 1024;
/** What one view may read. Files past it are not shown. */
const MAX_TOTAL_BYTES = 32 * 1024 * 1024;
/** Under the output limit of one git call. */
const BATCH_BYTES = 8 * 1024 * 1024;
const MAX_COMMITS = 100;
const SUBMODULE_MODE = "160000";

/** A file in a tree: null when the tree does not have it. */
export type FileVersion = { readonly mode: string; readonly sha: string } | null;
export type PathChange = { readonly before: FileVersion; readonly after: FileVersion };
/** By path. */
export type TreeDiff = ReadonlyMap<string, PathChange>;

export const isSameVersion = (a: FileVersion, b: FileVersion): boolean =>
  a?.sha === b?.sha && a?.mode === b?.mode;

const DIFF_TREE = ["diff-tree", "--stdin", "-r", "-z", "--raw", "--no-renames", "--no-abbrev"];
const DIFF_COMMITS = [...DIFF_TREE, "--root", "--diff-merges=first-parent"];

const versionOf = (mode: string, sha: string): FileVersion =>
  mode === "000000" ? null : { mode, sha };

/**
 * What `diff-tree --stdin` printed, by the input line each part is for. A line whose object is
 * missing has no part.
 */
function parseDiffs(output: string): Map<string, TreeDiff> {
  const diffs = new Map<string, TreeDiff>();
  let current = new Map<string, PathChange>();
  let at = 0;
  const until = (end: number): string => {
    const text = output.slice(at, end === -1 ? output.length : end);
    at = end === -1 ? output.length : end + 1;
    return text;
  };
  while (at < output.length) {
    if (output[at] === ":") {
      const [oldMode = "", newMode = "", oldSha = "", newSha = ""] = until(output.indexOf("\0", at))
        .slice(1)
        .split(" ");
      const path = until(output.indexOf("\0", at));
      current.set(path, { before: versionOf(oldMode, oldSha), after: versionOf(newMode, newSha) });
      continue;
    }
    // A pair of trees ends in a line break, a commit in a NUL.
    const end = output.slice(at).search(/[\n\0]/);
    current = new Map();
    diffs.set(until(end === -1 ? -1 : at + end), current);
  }
  return diffs;
}

async function diffLines(
  gitDir: string,
  args: readonly string[],
  lines: readonly string[],
): Promise<ReadonlyMap<string, TreeDiff>> {
  if (lines.length === 0) return new Map();
  const result = await runGit({ cwd: gitDir, args, stdin: `${lines.join("\n")}\n` });
  if (result.kind === "ok") return parseDiffs(result.stdout);
  if (lines.length === 1) return new Map();
  // A missing folder inside a tree ends git, so the lines after it have no answer.
  const each = await Promise.all(lines.map((line) => diffLines(gitDir, args, [line])));
  return new Map(each.flatMap((diffs) => [...diffs]));
}

/** What changed from one tree to the other; undefined when an object of either is gone. */
export async function diffTrees(
  gitDir: string,
  pairs: readonly { readonly from: string; readonly to: string }[],
): Promise<(TreeDiff | undefined)[]> {
  const lines = pairs.map(({ from, to }) => `${from} ${to}`);
  const diffs = await diffLines(gitDir, DIFF_TREE, [...new Set(lines)]);
  return lines.map((line) => diffs.get(line));
}

/** The tree of each commit; a commit that is gone has none. */
export async function treesOf(
  gitDir: string,
  commits: readonly string[],
): Promise<ReadonlyMap<string, string>> {
  if (commits.length === 0) return new Map();
  const result = await runGit({
    cwd: gitDir,
    args: ["cat-file", "--batch-check=%(objectname)"],
    stdin: commits.map((commit) => `${commit}^{tree}\n`).join(""),
  });
  if (result.kind !== "ok") return new Map();
  const trees = result.stdout.split("\n");
  return new Map(
    commits.flatMap((commit, at): [string, string][] => {
      const tree = trees[at] ?? "";
      return /^[0-9a-f]+$/.test(tree) ? [[commit, tree]] : [];
    }),
  );
}

/** Every commit in `to` and not in `from`, those of merged branches too. */
export async function commitsBetween(
  gitDir: string,
  { from, to }: { readonly from: string; readonly to: string },
): Promise<ReadonlySet<string>> {
  if (from === to) return new Set();
  const result = await runGit({ cwd: gitDir, args: ["rev-list", to, `^${from}`, "--"] });
  return new Set(result.kind === "ok" ? result.stdout.split("\n") : []);
}

export type CommitDiff = { readonly sha: string; readonly diff: TreeDiff };

/** The commits in `to` and not in `from`, oldest first, each against its first parent. */
export async function readCommits(
  gitDir: string,
  { from, to }: { readonly from: string; readonly to: string },
): Promise<CommitDiff[]> {
  if (from === to) return [];
  const list = ["rev-list", "--reverse", "--first-parent", `--max-count=${MAX_COMMITS}`];
  const result = await runGit({ cwd: gitDir, args: [...list, to, `^${from}`, "--"] });
  if (result.kind !== "ok") return [];
  const shas = result.stdout.split("\n").filter((sha) => sha !== "");
  const diffs = await diffLines(gitDir, DIFF_COMMITS, shas);
  return shas.flatMap((sha) => {
    const diff = diffs.get(sha);
    return diff === undefined ? [] : [{ sha, diff }];
  });
}

/** The lines of each version by sha. One that is not text, too large or gone is left out. */
export async function readTexts(
  gitDir: string,
  versions: readonly FileVersion[],
): Promise<ReadonlyMap<string, readonly string[]>> {
  const shas = new Set(
    versions.flatMap((file) => (file === null || file.mode === SUBMODULE_MODE ? [] : [file.sha])),
  );
  const texts = new Map<string, readonly string[]>();
  if (shas.size === 0) return texts;
  const sizes = await runGit({
    cwd: gitDir,
    args: ["cat-file", "--batch-check=%(objectname) %(objectsize)"],
    stdin: `${[...shas].join("\n")}\n`,
  });
  if (sizes.kind !== "ok") return texts;
  const batches: string[][] = [];
  let total = 0;
  let room = 0;
  for (const line of sizes.stdout.split("\n")) {
    const [sha = "", size = ""] = line.split(" ");
    // `<sha> missing` for an object that is gone.
    const bytes = /^\d+$/.test(size) ? Number(size) : Number.POSITIVE_INFINITY;
    if (bytes > MAX_FILE_BYTES || total + bytes > MAX_TOTAL_BYTES) continue;
    total += bytes;
    if (batches.length === 0 || bytes > room) {
      batches.push([]);
      room = BATCH_BYTES;
    }
    room -= bytes;
    batches.at(-1)?.push(sha);
  }
  for (const batch of batches) {
    const result = await runGit({
      cwd: gitDir,
      args: ["cat-file", "--batch"],
      stdin: `${batch.join("\n")}\n`,
      encoding: "latin1",
    });
    if (result.kind !== "ok") continue;
    const output = result.stdout;
    let at = 0;
    while (at < output.length) {
      const start = output.indexOf("\n", at) + 1;
      const [sha = "", , size = ""] = output.slice(at, start - 1).split(" ");
      const bytes = output.slice(start, start + Number(size));
      if (!bytes.includes("\0")) texts.set(sha, linesOf(Buffer.from(bytes, "latin1").toString()));
      at = start + Number(size) + 1;
    }
  }
  return texts;
}
