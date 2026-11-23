/** Temp git repositories for the build-feature tests. No network, no system or global git config. */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const FIXTURE_GIT_ENV: Readonly<Record<string, string | undefined>> = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

export type Fixture = {
  readonly path: string;
  readonly git: (...args: string[]) => string;
  readonly write: (relativePath: string, content: string) => Promise<void>;
  /** `git add -A` and commit; returns the new commit's sha. */
  readonly commit: (message: string) => string;
};

/** A fresh directory under the OS temp dir, as a real path (macOS `/var` is a symlink). */
export async function tempDir(prefix: string): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), prefix)));
}

/** A new git repository at `dir` on `main` (bare if asked), or helpers for an `existing` checkout. */
export async function createFixture(
  dir: string,
  options: { readonly bare?: boolean; readonly existing?: boolean } = {},
): Promise<Fixture> {
  await mkdir(dir, { recursive: true });
  const git = (...args: string[]): string =>
    execFileSync("git", args, {
      cwd: dir,
      env: FIXTURE_GIT_ENV,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  if (options.existing !== true) {
    git("init", "--quiet", "--initial-branch=main", ...(options.bare === true ? ["--bare"] : []));
    // Per-repository identity and signing, never global.
    git("config", "user.name", "test");
    git("config", "user.email", "test@example.com");
    git("config", "commit.gpgSign", "false");
  }
  return {
    path: dir,
    git,
    write: async (relativePath, content) => {
      const target = join(dir, relativePath);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content);
    },
    commit: (message) => {
      git("add", "-A");
      git("commit", "--quiet", "--no-gpg-sign", "--allow-empty", "-m", message);
      return git("rev-parse", "HEAD").trim();
    },
  };
}
