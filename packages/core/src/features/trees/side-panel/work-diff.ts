/**
 * A worktree's work as one git patch: from the commit its branch was cut from to the files in the
 * folder now, uncommitted and untracked ones included, or to the branch's tip once the folder is
 * gone. The folder's own index is never written: git works on a copy.
 *
 * The contract's `DiffView` holds only a patch, so what is left out is said in the patch: a last
 * made-up file, `[not shown]`, lists the files past the size limit and the secret ones.
 */
import { spawn } from "node:child_process";
import { copyFile, mkdtemp, rm, stat, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { isSecretPath } from "@/features/files/secret-files";
import { describeFailure, runGit } from "@/lib/git/run-git";
import { scrubbedEnv } from "@/lib/git/scrubbed-env";

/** A larger patch is cut after the last file that fits. */
export const DIFF_MAX_BYTES = 2 * 1024 * 1024;
const MAX_FILES_LISTED = 200;
export const NOT_SHOWN = "[not shown]";

export type WorkDiffResult =
  | { readonly kind: "ok"; readonly patch: string }
  | { readonly kind: "failed"; readonly message: string };

type DiffSource = {
  readonly cwd: string;
  /** What git compares: `<base>` for the folder, `<base> <tip>` for a branch. */
  readonly revisions: readonly string[];
  readonly env: Readonly<Record<string, string>>;
};

/** Plain output whatever the repository's own config says, and no program of its choosing. */
const DIFF_FLAGS = ["--no-ext-diff", "--no-textconv", "--no-color", "--ignore-submodules=dirty"];

class GitError extends Error {}

async function git(
  { cwd, env }: Pick<DiffSource, "cwd" | "env">,
  args: readonly string[],
): Promise<string> {
  const result = await runGit({ cwd, args, env });
  if (result.kind !== "ok") throw new GitError(describeFailure(args, result));
  return result.stdout;
}

/** The changed paths; with `renames`, one per file section of the patch and in its order. */
async function changedPaths(source: DiffSource, renames: "--find-renames" | "--no-renames") {
  const args = ["diff", ...DIFF_FLAGS, renames, "--name-only", "-z", ...source.revisions, "--"];
  return (await git(source, args)).split("\0").filter((path) => path !== "");
}

/** The first `limit` bytes git prints; git is stopped once they arrive. */
function readHead(
  { cwd, env }: DiffSource,
  args: readonly string[],
  limit: number,
): Promise<{ readonly text: string; readonly isCut: boolean }> {
  return new Promise((done, reject) => {
    const child = spawn("git", args, {
      cwd,
      env: { ...scrubbedEnv(), ...env },
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    let length = 0;
    child.stdout.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      length += chunk.length;
      if (length > limit) child.kill("SIGKILL");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      const isCut = length > limit;
      if (code !== 0 && !isCut) {
        reject(new GitError(`git diff exited ${code}`));
        return;
      }
      done({ text: Buffer.concat(chunks).subarray(0, limit).toString("utf8"), isCut });
    });
  });
}

/** A new file in patch form. */
function madeUpFile(path: string, lines: readonly string[]): string {
  return [
    `diff --git a/${path} b/${path}`,
    "new file mode 100644",
    "--- /dev/null",
    `+++ b/${path}`,
    `@@ -0,0 +1,${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
    "",
  ].join("\n");
}

function listed(why: string, paths: readonly string[]): string[] {
  if (paths.length === 0) return [];
  const more = paths.length - MAX_FILES_LISTED;
  return [
    why,
    // A name with a line break would end the patch's line.
    ...paths.slice(0, MAX_FILES_LISTED).map((path) => `  ${path.replaceAll(/[\r\n]/g, "?")}`),
    ...(more > 0 ? [`  and ${more} more`] : []),
  ];
}

async function patchOf(source: DiffSource, maxBytes: number): Promise<string> {
  const secrets = (await changedPaths(source, "--no-renames")).filter(isSecretPath);
  const { text, isCut } = await readHead(
    source,
    [
      "diff",
      ...DIFF_FLAGS,
      "--find-renames",
      "--src-prefix=a/",
      "--dst-prefix=b/",
      ...source.revisions,
      "--",
      ".",
      ...secrets.map((path) => `:(top,exclude,literal)${path}`),
    ],
    maxBytes,
  );
  let patch = text;
  let left: string[] = [];
  if (isCut) {
    // Content lines start with a space, `+` or `-`, so only a file section starts like this.
    patch = text.slice(0, text.lastIndexOf("\ndiff --git ") + 1);
    const kept = patch.match(/^diff --git /gm)?.length ?? 0;
    const isSecret = new Set(secrets);
    const paths = await changedPaths(source, "--find-renames");
    left = paths.filter((path) => !isSecret.has(path)).slice(kept);
  }
  const lines = [
    ...listed(`The diff is larger than ${maxBytes / 1024} KB, so these files are left out:`, left),
    ...listed("Secret files, not opened here:", secrets),
  ];
  return lines.length === 0 ? patch : `${patch}${madeUpFile(NOT_SHOWN, lines)}`;
}

async function caught(work: () => Promise<string>): Promise<WorkDiffResult> {
  try {
    return { kind: "ok", patch: await work() };
  } catch (error) {
    if (error instanceof GitError) return { kind: "failed", message: error.message };
    throw error;
  }
}

/** The work in a worktree's folder. */
export function folderDiff({
  path,
  baseSha,
  maxBytes = DIFF_MAX_BYTES,
}: {
  readonly path: string;
  readonly baseSha: string;
  readonly maxBytes?: number;
}): Promise<WorkDiffResult> {
  return caught(async () => {
    const dir = await mkdtemp(join(tmpdir(), "pi-canopy-diff-"));
    try {
      const index = join(dir, "index");
      const args = ["rev-parse", "--git-path", "index"];
      const own = (await git({ cwd: path, env: {} }, args)).trim();
      // The copy keeps what git knows of unchanged files, so it does not read them all again.
      // Git reads a file again when it changed no earlier than the index, so a newer copy would hide
      // an edit of the same size. Whole seconds, read first: the copy is never newer.
      const written = Math.floor((await stat(resolve(path, own))).mtimeMs / 1000);
      await copyFile(resolve(path, own), index);
      await utimes(index, written, written);
      const env = { GIT_INDEX_FILE: index };
      // Drops the unmerged entries of a conflict; the files with their markers are what is shown.
      await git({ cwd: path, env }, ["read-tree", "--reset", "HEAD"]);
      await git({ cwd: path, env }, ["add", "--intent-to-add", "--", "."]);
      return await patchOf({ cwd: path, revisions: [baseSha], env }, maxBytes);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}

/** The work on a branch whose folder is gone. */
export function branchDiff({
  repoPath,
  branch,
  baseSha,
  maxBytes = DIFF_MAX_BYTES,
}: {
  readonly repoPath: string;
  readonly branch: string;
  readonly baseSha: string;
  readonly maxBytes?: number;
}): Promise<WorkDiffResult> {
  return caught(() =>
    patchOf({ cwd: repoPath, revisions: [baseSha, `refs/heads/${branch}`], env: {} }, maxBytes),
  );
}
