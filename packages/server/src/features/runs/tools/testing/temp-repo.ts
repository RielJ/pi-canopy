/** Temp git repositories for the discuss-tool tests. No network, no global git config. */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isCommitSha, type CommitSha } from "../git-tree";
import { TEST_GIT_ENV } from "@/lib/git/test-git-env";

const GIT_ENV = TEST_GIT_ENV;

export type TempRepo = {
  /** Real path of the checkout. */
  readonly path: string;
  readonly git: (...args: string[]) => string;
  readonly write: (relativePath: string, content: string | Buffer) => Promise<void>;
  readonly link: (relativePath: string, target: string) => Promise<void>;
  /** `git add -A` and commit; returns the new commit's sha. */
  readonly commit: (message: string) => CommitSha;
};

/** A fresh directory under the OS temp dir, as a real path (macOS `/var` is a symlink). */
export async function tempDir(prefix: string): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), prefix)));
}

export async function createTempRepo(dir: string): Promise<TempRepo> {
  await mkdir(dir, { recursive: true });
  const git = (...args: string[]): string =>
    execFileSync("git", args, { cwd: dir, env: GIT_ENV, encoding: "utf8" });
  git("init", "--quiet", "--initial-branch=main");
  return {
    path: dir,
    git,
    write: async (relativePath, content) => {
      const target = join(dir, relativePath);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    },
    link: async (relativePath, target) => {
      const at = join(dir, relativePath);
      await mkdir(dirname(at), { recursive: true });
      await symlink(target, at);
    },
    commit: (message) => {
      git("add", "-A");
      git("commit", "--quiet", "--no-gpg-sign", "-m", message);
      const sha = git("rev-parse", "HEAD").trim();
      if (!isCommitSha(sha)) throw new Error(`not a sha: ${sha}`);
      return sha;
    },
  };
}

export async function removeDir(dir: string): Promise<void> {
  // A git process the closed server started can still write a file as rm walks the tree, which
  // fails with ENOTEMPTY; Node's rm retries that itself.
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
