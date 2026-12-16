/**
 * `git status --porcelain=v2 -z` records keyed by path, and the paths that changed between two
 * snapshots. The server's owns guard and the pi host's `wrote` hook use them to find what a bash
 * call changed: only one node writes in a worktree, so every new or different record belongs to
 * the call. A second change to a file that was already dirty shows the same record and is missed.
 */

/** Path → its whole status record. */
export type StatusRecords = ReadonlyMap<string, string>;

/** The git arguments whose stdout {@link parseStatus} reads. */
export const STATUS_ARGS = ["status", "--porcelain=v2", "-z", "--untracked-files=all"] as const;

/** Space-separated fields before the path, per porcelain v2 record type. */
const FIELDS_BEFORE_PATH: Readonly<Record<string, number>> = { "1": 8, "2": 9, u: 10, "?": 1 };

/**
 * Parse `git status --porcelain=v2 -z`. v2 is used because every record starts with its type
 * letter: a trimmed stdout would eat v1's leading space (` M a.ts`). A rename record (`2 …`) is
 * followed by its original path as a separate NUL field, which is skipped.
 */
export function parseStatus(stdout: string): StatusRecords {
  const records = new Map<string, string>();
  const fields = stdout.split("\0");
  for (let i = 0; i < fields.length; i += 1) {
    const record = fields[i] ?? "";
    const type = record.slice(0, 1);
    const before = FIELDS_BEFORE_PATH[type];
    if (type === "2") i += 1;
    if (before === undefined) continue;
    const path = record.split(" ").slice(before).join(" ");
    if (path !== "") records.set(path, record);
  }
  return records;
}

/** The paths whose status record is new or different in `after`. */
export function changedPaths(before: StatusRecords, after: StatusRecords): string[] {
  return [...after].filter(([path, record]) => before.get(path) !== record).map(([path]) => path);
}
