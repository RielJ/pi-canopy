/**
 * File links on a retired build thread (spec W10.7): its worktree is gone (FR-26) but its branch
 * may remain, so the file is read from the branch's tip with git, never from disk.
 *
 * Resolution matches `read-file.ts`: an exact repo-relative path wins, else a relative path is a
 * suffix of whole segments matched over `git ls-tree -r <branch>`. Absolute paths must lie inside
 * the old worktree or the repo. `..` escapes and `.git` are `invalid`; secret files are `secret`
 * unless `allowSecrets`. Symlinks and submodules are not followed: a link reads as its target text.
 */
import { spawn } from "node:child_process";
import { isAbsolute, posix, relative } from "node:path";
import { FILE_AMBIGUOUS_CANDIDATES_MAX } from "@pi-canopy/shared/api/endpoints";
import { runGit } from "@/features/build/git";
import { scrubbedEnv } from "@/lib/git/scrubbed-env";
import { FILE_CONTENT_MAX_BYTES, type FileResult, fileContent, secretRefusal } from "./read-file";

export type ReadBranchFileInput = {
  /** The root's repository, which holds the branch. */
  readonly repo: string;
  readonly branch: string;
  /** The removed worktree's path, so absolute paths the agent wrote still resolve. */
  readonly worktree: string;
  /** The path as the agent wrote it. */
  readonly path: string;
  readonly allowSecrets: boolean;
};

export type BranchFileResult =
  | { readonly kind: "no_branch" }
  | { readonly kind: "read"; readonly result: FileResult };

type TreeEntry = { readonly path: string; readonly object: string; readonly size: number };

/** The branch's tip commit, or undefined when the branch no longer exists. */
async function branchTip(repo: string, branch: string): Promise<string | undefined> {
  const result = await runGit({
    cwd: repo,
    args: ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`],
  });
  return result.kind === "ok" ? result.stdout.trim() : undefined;
}

/** Every blob in `commit`'s tree (`ls-tree -r --long`: `<mode> <type> <object> <size>\t<path>`). */
async function treeBlobs(repo: string, commit: string): Promise<TreeEntry[]> {
  const result = await runGit({ cwd: repo, args: ["ls-tree", "-r", "-z", "--long", commit] });
  if (result.kind !== "ok") return [];
  const entries: TreeEntry[] = [];
  for (const record of result.stdout.split("\0")) {
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const [, type, object, size] = record.slice(0, tab).split(/\s+/);
    if (type !== "blob" || object === undefined || size === undefined) continue;
    entries.push({ path: record.slice(tab + 1), object, size: Number(size) });
  }
  return entries;
}

/** The blob's first {@link FILE_CONTENT_MAX_BYTES} bytes; git is stopped once they arrive. */
function blobHead(repo: string, object: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["cat-file", "blob", object], {
      cwd: repo,
      env: scrubbedEnv(),
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    let length = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      length += chunk.length;
      if (length >= FILE_CONTENT_MAX_BYTES) child.kill("SIGKILL");
    });
    child.on("error", reject);
    child.on("close", () => {
      resolve(Buffer.concat(chunks).subarray(0, FILE_CONTENT_MAX_BYTES));
    });
  });
}

/** `child` relative to `parent` in POSIX form, or undefined when it is not inside it. */
function insideDir(parent: string, child: string): string | undefined {
  const rel = relative(parent, child);
  if (rel === "" || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) return undefined;
  return rel.split("\\").join("/");
}

/** The repo-relative path the agent meant, or an `invalid` result. */
function repoRelative(input: ReadBranchFileInput): string | FileResult {
  if (input.path.includes("\0"))
    return { kind: "invalid", message: "The path contains a NUL byte" };
  const outside: FileResult = {
    kind: "invalid",
    message: "The path is outside the thread's directory",
  };
  if (isAbsolute(input.path)) {
    const normalized = posix.normalize(input.path);
    return insideDir(input.worktree, normalized) ?? insideDir(input.repo, normalized) ?? outside;
  }
  const rel = posix.normalize(input.path.split("\\").join("/")).replace(/\/+$/, "");
  if (rel === "." || rel === ".." || rel.startsWith("../")) return outside;
  return rel.replace(/^\.\//, "");
}

function underGit(rel: string): boolean {
  return rel.split("/").includes(".git");
}

export async function readBranchFile(input: ReadBranchFileInput): Promise<BranchFileResult> {
  const tip = await branchTip(input.repo, input.branch);
  if (tip === undefined) return { kind: "no_branch" };
  const read = (result: FileResult): BranchFileResult => ({ kind: "read", result });

  const rel = repoRelative(input);
  if (typeof rel !== "string") return read(rel);
  if (underGit(rel)) return read({ kind: "invalid", message: "Paths under .git are not readable" });

  const blobs = await treeBlobs(input.repo, tip);
  const exact = blobs.find((entry) => entry.path === rel);
  const notFound: FileResult = { kind: "not_found", message: `No file matches ${input.path}` };
  let entry = exact;
  if (entry === undefined) {
    if (isAbsolute(input.path)) return read(notFound);
    const matches = blobs.filter((blob) => blob.path.endsWith(`/${rel}`));
    const [only, ...rest] = matches;
    if (only === undefined) return read(notFound);
    if (rest.length > 0) {
      return read({
        kind: "ambiguous",
        message: `${matches.length} files match ${input.path}`,
        candidates: matches.slice(0, FILE_AMBIGUOUS_CANDIDATES_MAX).map((match) => match.path),
      });
    }
    entry = only;
  }
  if (underGit(entry.path)) {
    return read({ kind: "invalid", message: "Paths under .git are not readable" });
  }
  const secret = secretRefusal(entry.path, input.allowSecrets);
  if (secret !== undefined) return read(secret);
  const bytes = await blobHead(input.repo, entry.object);
  return read(fileContent({ path: entry.path, bytes, size: entry.size }));
}
