/**
 * The files a node changed in its own worktree. Its branch also holds other nodes' work: children
 * that landed on it, and the branch above it, merged in before its own work lands. A commit another
 * branch has too is theirs, or was seen before it landed, so only commits on no other branch count.
 */
import { describeFailure, runGit } from "@/lib/git/run-git";
import type { GitStep } from "../worktrees/worktree-git";

/** `git log` puts a line break before a commit's first path. */
const paths = (stdout: string): string[] =>
  stdout
    .split("\0")
    .map((path) => path.replace(/^\n+/, ""))
    .filter((path) => path !== "");

export async function changedFiles(input: {
  readonly worktree: string;
  readonly branch: string;
  readonly baseSha: string;
  /** Kills git when aborted. */
  readonly signal?: AbortSignal;
}): Promise<GitStep<{ readonly files: readonly string[] }>> {
  const { worktree, branch, baseSha, signal } = input;
  const git = (args: readonly string[]) => runGit({ cwd: worktree, args, signal });

  const range = ["HEAD", "--not", baseSha, `--exclude=${branch}`, "--branches"];
  const reads: (readonly string[])[] = [
    ["log", "--no-merges", "--no-renames", "--name-only", "-z", "--format=", ...range],
  ];
  // An open merge lists the other side's files as changes; the node only resolves them.
  const merging = await git(["rev-parse", "--quiet", "--verify", "MERGE_HEAD"]);
  if (merging.kind !== "ok") {
    reads.push(
      ["diff", "--name-only", "--no-renames", "-z", "HEAD"],
      ["ls-files", "--others", "--exclude-standard", "-z"],
    );
  }
  const files = new Set<string>();
  for (const args of reads) {
    const result = await git(args);
    if (result.kind !== "ok") return { kind: "failed", message: describeFailure(args, result) };
    for (const path of paths(result.stdout)) files.add(path);
  }
  return { kind: "ok", files: [...files] };
}
