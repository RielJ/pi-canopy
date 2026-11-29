/**
 * Tree-roles FR-DE7 and O1: the quick checks a Discuss node's edits pass before they land. They are
 * the repository root's `typecheck` and `lint` package scripts, run whole. With neither script,
 * edits land without checks and the landing notice says so.
 *
 * Decided for this run (O1): no project setting yet, and no scoping to the changed paths. A
 * `quickChecks` project setting can override this list later.
 */
import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { LOCKFILE_NAMES, scriptAllowlist } from "@/features/runs/tools/repo-scripts";

export type QuickCheck = readonly [string, ...string[]];

const QUICK_CHECK_NAMES = ["typecheck", "lint"] as const;

/** Pure: the argv of each quick-check script that `packageJson` defines, in a fixed order. */
export function quickChecksFrom(input: {
  readonly packageJson: string | undefined;
  readonly lockfiles: readonly string[];
}): readonly QuickCheck[] {
  const { commands } = scriptAllowlist(
    input.packageJson === undefined
      ? { lockfiles: input.lockfiles }
      : { packageJson: input.packageJson, lockfiles: input.lockfiles },
  );
  return QUICK_CHECK_NAMES.flatMap((name) => {
    const command = commands.find((each) => each.name === name);
    return command === undefined ? [] : [command.argv];
  });
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** The quick checks of the checkout at `worktree`, read from disk. */
export async function readQuickChecks(worktree: string): Promise<readonly QuickCheck[]> {
  const packageJson = await readFile(join(worktree, "package.json"), "utf8").catch(() => undefined);
  const present = await Promise.all(LOCKFILE_NAMES.map((name) => exists(join(worktree, name))));
  return quickChecksFrom({
    packageJson,
    lockfiles: LOCKFILE_NAMES.filter((_, index) => present[index] === true),
  });
}
