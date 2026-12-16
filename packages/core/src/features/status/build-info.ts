/**
 * The Version row and the `dev`/`prod` header chip of the ⋯ menu status card (loop factory FR-U1).
 */
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { StatusViewSchema, type StatusView } from "@pi-canopy/shared/projects/project-requests";
import type { z } from "zod";
import { version } from "@/app/version";
import { scrubbedEnv } from "@/lib/git/scrubbed-env";

const execFileAsync = promisify(execFile);

/** The `release` field of the status view, without its null and absent forms. */
const ReleaseInfoSchema = StatusViewSchema.shape.release.unwrap().unwrap();
type ReleaseInfo = z.infer<typeof ReleaseInfoSchema>;

export type BuildInfo = Pick<StatusView, "commit" | "env" | "release">;

/**
 * `<release>/RELEASE`, resolved from this file (`packages/server/src/features/status/`). `just
 * release` writes it (`sha=`, `ref=`, `built=` lines); a working tree has none.
 */
export const DEFAULT_RELEASE_FILE = fileURLToPath(
  new URL("../../../../../RELEASE", import.meta.url),
);

/** The short form of a sha, as `git rev-parse --short` prints it. */
export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

/**
 * The running server's build. In a release (a `RELEASE` file), `release` carries its sha and build
 * time and `commit` is the short sha. Otherwise `release` is null and `commit` is the short git
 * commit of the checkout holding `sourceDir`, or `v<package version>` outside a git checkout.
 * `env` is `prod` when `NODE_ENV` is `production`, else `dev`.
 */
export async function readBuildInfo({
  sourceDir = import.meta.dirname,
  releaseFile = DEFAULT_RELEASE_FILE,
  env = process.env,
}: {
  sourceDir?: string;
  releaseFile?: string;
  env?: Readonly<Record<string, string | undefined>>;
} = {}): Promise<BuildInfo> {
  const release = await readReleaseInfo(releaseFile);
  return {
    commit:
      release === null ? ((await shortCommit(sourceDir)) ?? `v${version}`) : shortSha(release.sha),
    env: env["NODE_ENV"] === "production" ? "prod" : "dev",
    release,
  };
}

/** The `sha=` and `built=` lines of a `RELEASE` file, or null without a readable, valid file. */
export async function readReleaseInfo(file: string): Promise<ReleaseInfo | null> {
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    return null;
  }
  const parsed = ReleaseInfoSchema.safeParse({
    sha: /^sha=(\S+)$/m.exec(text)?.[1],
    builtAt: /^built=(\S+)$/m.exec(text)?.[1],
  });
  return parsed.success ? parsed.data : null;
}

async function shortCommit(cwd: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--short", "HEAD"], {
      cwd,
      env: scrubbedEnv(),
      timeout: 5_000,
    });
    const commit = stdout.trim();
    return commit === "" ? null : commit;
  } catch {
    return null;
  }
}
