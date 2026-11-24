/**
 * The Version row and the `dev`/`prod` header chip of the ⋯ menu status card (loop factory FR-U1).
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { StatusView } from "@pi-canopy/shared/projects/status-view";
import { version } from "@/app/version";
import { scrubbedEnv } from "@/lib/git/scrubbed-env";

const execFileAsync = promisify(execFile);

export type BuildInfo = Pick<StatusView, "commit" | "env">;

/**
 * The running server's build: `commit` is the short git commit of the checkout holding
 * `sourceDir`, or `v<package version>` outside a git checkout. `env` is `prod` when `NODE_ENV` is
 * `production`, else `dev`.
 */
export async function readBuildInfo({
  sourceDir = import.meta.dirname,
  env = process.env,
}: {
  sourceDir?: string;
  env?: Readonly<Record<string, string | undefined>>;
} = {}): Promise<BuildInfo> {
  return {
    commit: (await shortCommit(sourceDir)) ?? `v${version}`,
    env: env["NODE_ENV"] === "production" ? "prod" : "dev",
  };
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
