/** Temp git repositories for the discuss-tool tests. No network, no global git config. */
import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { cp, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { TEST_GIT_ENV } from "@/lib/git/test-git-env";

const GIT_ENV = TEST_GIT_ENV;

export type TempRepo = {
  /** Real path of the checkout. */
  readonly path: string;
  readonly git: (...args: string[]) => string;
  readonly write: (relativePath: string, content: string | Buffer) => Promise<void>;
  readonly link: (relativePath: string, target: string) => Promise<void>;
  /** `git add -A` and commit; returns the new commit's sha. */
  readonly commit: (message: string) => string;
};

/** A fresh directory under the OS temp dir, as a real path (macOS `/var` is a symlink). */
export async function tempDir(prefix: string): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), prefix)));
}

export async function createTempRepo(dir: string): Promise<TempRepo> {
  await mkdir(dir, { recursive: true });
  const repo = repoAt(dir);
  repo.git("init", "--quiet", "--initial-branch=main");
  return repo;
}

type Template = { readonly path: string; readonly sha: string };
let template: Promise<Template> | undefined;

async function makeTemplate(): Promise<Template> {
  const path = await tempDir("pi-canopy-template-");
  process.once("exit", () => rmSync(path, { recursive: true, force: true }));
  const repo = await createTempRepo(path);
  // The sample hooks are most of a new repository's files, and git never runs them.
  await rm(join(path, ".git", "hooks"), { recursive: true, force: true });
  await repo.write("README.md", "one\n");
  return { path, sha: repo.commit("first") };
}

/**
 * A repository with one commit, "first", of a `README.md` that says "one". A copy of one that git
 * made once per worker: four git calls less per test than making it.
 */
export async function createReadmeRepo(
  dir: string,
): Promise<{ readonly repo: TempRepo; readonly baseSha: string }> {
  template ??= makeTemplate();
  const { path, sha } = await template;
  await cp(path, dir, { recursive: true });
  return { repo: repoAt(dir), baseSha: sha };
}

function repoAt(dir: string): TempRepo {
  const git = (...args: string[]): string =>
    execFileSync("git", args, { cwd: dir, env: GIT_ENV, encoding: "utf8" });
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
      return git("rev-parse", "HEAD").trim();
    },
  };
}

export async function removeDir(dir: string): Promise<void> {
  // A git process the closed server started can still write a file as rm walks the tree, which
  // fails with ENOTEMPTY; Node's rm retries that itself.
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
