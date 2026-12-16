/** What the repo's local `main` is, and how far the running release is behind it. No fetch. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { UpdateCommit } from "@pi-canopy/shared/devices/server-update";
import { scrubbedEnv } from "@/lib/git/scrubbed-env";

const run = promisify(execFile);

/** The branch an update builds. */
export const UPDATE_REF = "main";

async function git(repo: string, args: readonly string[]): Promise<string> {
  const { stdout } = await run("git", ["-C", repo, ...args], {
    env: scrubbedEnv(),
    timeout: 10_000,
  });
  return stdout.trim();
}

/** `git log -1` of local `main`: sha, subject and committer date. Throws when there is none. */
export async function readMain(repo: string): Promise<UpdateCommit> {
  const out = await git(repo, ["log", "-1", "--format=%H%x00%cI%x00%s", `${UPDATE_REF}^{commit}`]);
  const [sha = "", committedAt = "", subject = ""] = out.split("\0");
  if (sha === "" || committedAt === "") throw new Error(`no ${UPDATE_REF} in ${repo}`);
  return { sha, subject, committedAt };
}

/** Commits in `running..main`, or null when git can't count them (e.g. `running` is unknown). */
export async function commitsBehind(repo: string, running: string): Promise<number | null> {
  try {
    const count = Number(await git(repo, ["rev-list", "--count", `${running}..${UPDATE_REF}`]));
    return Number.isInteger(count) && count >= 0 ? count : null;
  } catch {
    return null;
  }
}
