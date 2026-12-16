import type { TaskRow } from "@pi-canopy/shared/contract/tasks/task";

type Seed = Pick<TaskRow, "id" | "title">;

export interface BulkOutcome<T extends Seed> {
  /** Seeds whose call succeeded or that needed no call. */
  done: readonly string[];
  /** Seeds whose call failed, in selection order. */
  failed: readonly T[];
}

/**
 * SP-22: runs one call per seed, one at a time, and keeps going past failures. `call` returns
 * `null` when the seed needs no change (it already has the tag, say), so no request goes out.
 */
export async function runBulk<T extends Seed>(
  rows: readonly T[],
  call: (row: T) => Promise<unknown> | null,
): Promise<BulkOutcome<T>> {
  const done: string[] = [];
  const failed: T[] = [];
  for (const row of rows) {
    const pending = call(row);
    if (pending === null) {
      done.push(row.id);
      continue;
    }
    try {
      // Sequential on purpose: one request at a time keeps the server's per-task writes ordered.
      // oxlint-disable-next-line no-await-in-loop
      await pending;
      done.push(row.id);
    } catch {
      failed.push(row);
    }
  }
  return { done, failed };
}

/** "Couldn't close A, B and 2 more" — names up to three failed seeds (SP-22). */
export function bulkFailureMessage(verb: string, failed: readonly Pick<Seed, "title">[]): string {
  const names = failed.slice(0, 3).map((row) => row.title);
  const more = failed.length - names.length;
  const list =
    more > 0
      ? `${names.join(", ")} and ${more} more`
      : names.length > 1
        ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`
        : (names[0] ?? "");
  return `Couldn't ${verb} ${list}`;
}
