/**
 * The project folder before a worktree is cut from it: its branch and its uncommitted files (BU-8,
 * BU-9 of sessions-spec.md).
 *
 * This is the user's own checkout and the commit is theirs, so git reads their global config here:
 * their name, their ignore file, and filters such as LFS.
 */
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CHECKOUT_MAX_FILES,
  type CheckoutFile,
  type CheckoutView,
} from "@pi-canopy/shared/cards/project-cards";
import type { Repo } from "@pi-canopy/shared/threads/thread-fields";
import { err, ok, type Result } from "@/features/harness/port/result";
import { describeFailure, type GitResult, runGit } from "@/lib/git/run-git";
import { repairWorkFolders } from "../worktrees/work-folder-files";
import { commitOf } from "../worktrees/worktree-git";

/** A new file above this size shows no line count. */
const MAX_COUNTED_BYTES = 1024 * 1024;

const git = (cwd: string, args: readonly string[]): Promise<GitResult> =>
  runGit({ cwd, args, userConfig: true });

/** The branch checked out at `path`; null when it is detached. */
async function branchAt(path: string): Promise<string | null> {
  const head = await git(path, ["symbolic-ref", "--quiet", "--short", "HEAD"]);
  return head.kind === "ok" ? head.stdout.trim() : null;
}

/** Where a worktree cut now starts, and lands: the checked-out branch, else the tree's base. */
export async function startRepo(repo: Repo): Promise<Repo> {
  const branch = (await branchAt(repo.path)) ?? repo.baseBranch;
  const sha = await commitOf(repo.path, `refs/heads/${branch}`);
  return sha === undefined ? repo : { ...repo, baseBranch: branch, baseSha: sha };
}

const isUnmerged = (code: string): boolean => code.includes("U") || code === "AA" || code === "DD";

function changeOf(code: string): CheckoutFile["change"] {
  if (code.includes("D")) return "deleted";
  return code === "??" || code.startsWith("A") ? "added" : "modified";
}

/** The lines of an untracked file; null for one that is binary, large, or not a plain file. */
async function linesOf(file: string): Promise<number | null> {
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.size > MAX_COUNTED_BYTES) return null;
    const bytes = await readFile(file);
    if (bytes.includes(0)) return null;
    const newlines = bytes.reduce((count, byte) => (byte === 10 ? count + 1 : count), 0);
    return bytes.length > 0 && bytes.at(-1) !== 10 ? newlines + 1 : newlines;
  } catch {
    return null;
  }
}

/** Why canopy cannot commit the files; null when it can. */
async function commitProblemOf(args: {
  readonly path: string;
  readonly branch: string | null;
  readonly codes: readonly string[];
}): Promise<string | null> {
  const { path, branch, codes } = args;
  if (branch === null) return "The project folder is not on a branch.";
  if (codes.some(isUnmerged)) return "Some files have merge conflicts.";
  const merge = await git(path, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]);
  if (merge.kind === "ok") return "A merge is in progress.";
  const author = await git(path, ["-c", "user.useConfigOnly=true", "var", "GIT_AUTHOR_IDENT"]);
  return author.kind === "ok" ? null : "Git has no user.name and user.email to commit with.";
}

/** The error is what git said. */
export async function readCheckout(repo: Repo): Promise<Result<CheckoutView, string>> {
  const { path, baseBranch } = repo;
  const top = await git(path, ["rev-parse", "--show-toplevel"]);
  if (top.kind !== "ok") return err(describeFailure(["rev-parse", "--show-toplevel"], top));
  const root = top.stdout.replace(/\n$/, "");
  await repairWorkFolders(path);
  const statusArgs = [
    "status",
    "--porcelain",
    "-z",
    "--untracked-files=all",
    "--no-renames",
    // A commit here cannot take what is uncommitted inside a submodule.
    "--ignore-submodules=dirty",
  ];
  const diffArgs = [
    "diff",
    "HEAD",
    "--numstat",
    "-z",
    "--no-renames",
    "--no-ext-diff",
    "--ignore-submodules=dirty",
  ];
  const [branch, status, diff] = await Promise.all([
    branchAt(path),
    git(root, statusArgs),
    git(root, diffArgs),
  ]);
  if (status.kind !== "ok") return err(describeFailure(statusArgs, status));
  if (diff.kind !== "ok") return err(describeFailure(diffArgs, diff));

  const counts = new Map<string, { added: number | null; removed: number | null }>();
  for (const line of diff.stdout.split("\0")) {
    const match = /^(\d+|-)\t(\d+|-)\t(.+)$/s.exec(line);
    if (match === null) continue;
    const [, added = "-", removed = "-", file = ""] = match;
    const count = (text: string): number | null => (text === "-" ? null : Number(text));
    counts.set(file, { added: count(added), removed: count(removed) });
  }
  const entries = status.stdout
    .split("\0")
    .filter((line) => line.length > 3)
    .map((line) => ({ code: line.slice(0, 2), path: line.slice(3) }));
  const files = await Promise.all(
    entries.slice(0, CHECKOUT_MAX_FILES).map(async (entry): Promise<CheckoutFile> => {
      const counted =
        entry.code === "??"
          ? { added: await linesOf(join(root, entry.path)), removed: 0 }
          : (counts.get(entry.path) ?? { added: null, removed: null });
      return { path: entry.path, change: changeOf(entry.code), ...counted };
    }),
  );
  return ok({
    branch,
    baseBranch,
    files,
    total: entries.length,
    commitProblem:
      entries.length === 0
        ? null
        : await commitProblemOf({ path: root, branch, codes: entries.map(({ code }) => code) }),
    version: createHash("sha256")
      .update(JSON.stringify([branch, status.stdout, diff.stdout]))
      .digest("hex"),
  });
}

/** Commits every uncommitted file on the checked-out branch, as the user. */
export async function commitCheckout(args: {
  readonly path: string;
  readonly message: string;
}): Promise<Result<void, string>> {
  await repairWorkFolders(args.path);
  for (const step of [
    ["add", "--all"],
    ["commit", "--quiet", "-m", args.message],
  ]) {
    const done = await git(args.path, step);
    if (done.kind !== "ok") return err(describeFailure(step.slice(0, 1), done));
  }
  return ok(undefined);
}
