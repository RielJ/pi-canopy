/**
 * Read-only access to one commit of a repository through git plumbing. Nothing here reads the
 * working tree: blobs come from `git cat-file`, listings from `git ls-tree`, and search from
 * `git grep <commit>`, so uncommitted changes are invisible and symlinks are never followed.
 */
import type { Context } from "@earendil-works/chord/context";
import { type CommitSha, isCommitSha } from "@/lib/git/commit-sha";
import { capture } from "./exec";
import { safeGitArgv } from "./git-safety";
import { escapeGlob } from "./paths";

export { type CommitSha, isCommitSha };

export type TreeEntryKind = "file" | "directory" | "symlink" | "submodule";

export type TreeEntry = {
  readonly name: string;
  readonly kind: TreeEntryKind;
  readonly oid: string;
  /** Bytes for blobs; undefined for trees and submodules. */
  readonly size: number | undefined;
};

export type GitTree = {
  readonly repoPath: string;
  readonly commit: CommitSha;
};

export type GitResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: string };

const GIT_TIMEOUT_MS = 30_000;

/**
 * The full commit id for `abbreviated`, a hex object id of 4 or more characters (threads store the
 * root's `baseSha` as `git rev-parse --short` output). `undefined` when the input is not hex, or it
 * does not name exactly one commit in `repoPath`.
 */
export async function resolveCommit(
  repoPath: string,
  abbreviated: string,
  context: Context,
): Promise<CommitSha | undefined> {
  // Hex only, so the argument can be neither an option nor a ref name.
  if (!/^[0-9a-f]{4,64}$/.test(abbreviated)) return undefined;
  return revParseCommit(repoPath, abbreviated, context);
}

/**
 * The commit local branch `branch` points at (a build thread's `pi-canopy/…` branch). `undefined`
 * when the name carries revision syntax (`..`, `^`, `~`, `:`, `@{`, spaces) or the branch does not
 * exist. Resolved as `refs/heads/<branch>`, so it can be neither an option nor a tag or sha.
 */
export async function resolveBranchHead(
  repoPath: string,
  branch: string,
  context: Context,
): Promise<CommitSha | undefined> {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch) || branch.includes("..")) return undefined;
  return revParseCommit(repoPath, `refs/heads/${branch}`, context);
}

async function revParseCommit(
  repoPath: string,
  rev: string,
  context: Context,
): Promise<CommitSha | undefined> {
  const result = await capture({
    argv: safeGitArgv("rev-parse", ["--verify", "--quiet", `${rev}^{commit}`]),
    cwd: repoPath,
    maxStdoutBytes: 1024,
    timeoutMs: GIT_TIMEOUT_MS,
    context,
  });
  if (result.kind === "failed" || result.exitCode !== 0) return undefined;
  const sha = result.stdout.toString("utf8").trim();
  return isCommitSha(sha) ? sha : undefined;
}

function kindOf(mode: string): TreeEntryKind {
  if (mode === "040000") return "directory";
  if (mode === "120000") return "symlink";
  if (mode === "160000") return "submodule";
  return "file";
}

/** Parse `git ls-tree -z -l` output: `<mode> SP <type> SP <oid> SP+ <size> TAB <name> NUL`. */
export function parseLsTree(output: string): TreeEntry[] {
  const entries: TreeEntry[] = [];
  for (const record of output.split("\0")) {
    if (record === "") continue;
    const tab = record.indexOf("\t");
    const [mode, , oid, size] = record.slice(0, tab).split(/ +/);
    if (mode === undefined || oid === undefined || size === undefined) continue;
    entries.push({
      name: record.slice(tab + 1),
      kind: kindOf(mode),
      oid,
      size: size === "-" ? undefined : Number(size),
    });
  }
  return entries;
}

/** The entries of directory `dir` (`""` for the root) at the tree's commit. */
export async function listTree(
  tree: GitTree,
  dir: string,
  context: Context,
): Promise<GitResult<TreeEntry[]>> {
  const result = await capture({
    // `<commit>:<dir>` names a tree object; git resolves the path inside the object database and
    // fails if any component is a symlink or missing, so nothing outside the commit is reachable.
    argv: safeGitArgv("ls-tree", ["-z", "-l", `${tree.commit}:${dir}`]),
    cwd: tree.repoPath,
    maxStdoutBytes: 16 * 1024 * 1024,
    timeoutMs: GIT_TIMEOUT_MS,
    context,
  });
  if (result.kind === "failed")
    return { ok: false, reason: `git ls-tree failed: ${result.message}` };
  if (result.exitCode !== 0) {
    return {
      ok: false,
      reason:
        dir === "" ? "Cannot list the repository root." : `Not a directory at this commit: ${dir}`,
    };
  }
  return { ok: true, value: parseLsTree(result.stdout.toString("utf8")) };
}

/** The tree entry at `path` (non-empty), found by listing its parent directory. */
export async function entryAt(
  tree: GitTree,
  path: string,
  context: Context,
): Promise<GitResult<TreeEntry>> {
  const slash = path.lastIndexOf("/");
  const parent = slash === -1 ? "" : path.slice(0, slash);
  const name = path.slice(slash + 1);
  const listing = await listTree(tree, parent, context);
  const entry = listing.ok ? listing.value.find((e) => e.name === name) : undefined;
  if (entry === undefined) return { ok: false, reason: `No such path at this commit: ${path}` };
  return { ok: true, value: entry };
}

/** The bytes of blob `oid`, up to `maxBytes`. */
export async function readBlob(
  tree: GitTree,
  oid: string,
  maxBytes: number,
  context: Context,
): Promise<GitResult<{ readonly bytes: Buffer; readonly truncated: boolean }>> {
  const result = await capture({
    argv: safeGitArgv("cat-file", ["blob", oid]),
    cwd: tree.repoPath,
    maxStdoutBytes: maxBytes,
    timeoutMs: GIT_TIMEOUT_MS,
    context,
  });
  if (result.kind === "failed")
    return { ok: false, reason: `git cat-file failed: ${result.message}` };
  if (result.exitCode !== 0 && !result.truncated) {
    return { ok: false, reason: `git cat-file failed: ${result.stderr.trim()}` };
  }
  return { ok: true, value: { bytes: result.stdout, truncated: result.truncated } };
}

/** `dir` as a literal pathspec, or `dir/glob` as a glob pathspec with `dir`'s metacharacters escaped. */
function grepPathspec(dir: string, glob: string | undefined): string {
  // `:(top,literal).` matches nothing in `git grep <commit>`; plain `:(top)` is the whole tree.
  if (glob === undefined) return dir === "" ? ":(top)" : `:(top,literal)${dir}`;
  const base = dir === "" ? "" : `${escapeGlob(dir)}/`;
  const anyDepth = glob.includes("/") ? "" : "**/";
  return `:(top,glob)${base}${anyDepth}${glob}`;
}

export type GrepMatch = { readonly path: string; readonly line: number; readonly text: string };

/**
 * Search the commit with `git grep -E`. `dir` limits the search to a directory; `glob` (git
 * pathspec glob, `**` crosses directories) filters file paths under it. A glob without `/`
 * matches at any depth, like `rg -g`.
 */
export async function grepTree(
  tree: GitTree,
  input: {
    readonly pattern: string;
    readonly dir: string;
    readonly glob: string | undefined;
    readonly ignoreCase: boolean;
    readonly maxBytes: number;
  },
  context: Context,
): Promise<GitResult<{ readonly matches: GrepMatch[]; readonly truncated: boolean }>> {
  const pathspec = grepPathspec(input.dir, input.glob);
  const result = await capture({
    argv: safeGitArgv("grep", [
      "-z",
      "-n",
      "-I",
      "--no-color",
      "--full-name",
      "-E",
      ...(input.ignoreCase ? ["-i"] : []),
      "-e",
      input.pattern,
      tree.commit,
      "--",
      pathspec,
    ]),
    cwd: tree.repoPath,
    maxStdoutBytes: input.maxBytes,
    timeoutMs: GIT_TIMEOUT_MS,
    context,
  });
  if (result.kind === "failed") return { ok: false, reason: `git grep failed: ${result.message}` };
  // Exit 1 is "no match"; anything else without output is a bad pattern or pathspec.
  if (result.exitCode > 1 && !result.truncated) {
    return { ok: false, reason: `git grep failed: ${result.stderr.trim()}` };
  }
  const prefix = `${tree.commit}:`;
  const matches: GrepMatch[] = [];
  const lines = result.stdout.toString("utf8").split("\n");
  // A truncated tail line is partial; drop it.
  if (result.truncated) lines.pop();
  for (const record of lines) {
    const [rawPath, line, ...rest] = record.split("\0");
    if (rawPath === undefined || line === undefined || rest.length === 0) continue;
    matches.push({
      path: rawPath.startsWith(prefix) ? rawPath.slice(prefix.length) : rawPath,
      line: Number(line),
      text: rest.join("\0"),
    });
  }
  return { ok: true, value: { matches, truncated: result.truncated } };
}
