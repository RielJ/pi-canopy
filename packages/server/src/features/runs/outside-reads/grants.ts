/**
 * Outside-read grants on the thread doc (`outsideReadGrants`): real folders outside the repo the
 * user allowed a discuss thread's read tools and `run` to read. Adding is idempotent per folder, so
 * a replayed Allow never stores a second row.
 */
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";

export type OutsideReadGrant = NonNullable<ThreadDoc["outsideReadGrants"]>[number];

/** The grants after allowing `dir`, or undefined when `dir` is granted already. */
export function withGrant(
  grants: readonly OutsideReadGrant[] | undefined,
  dir: string,
  now: number,
): OutsideReadGrant[] | undefined {
  const current = grants ?? [];
  if (current.some((grant) => grant.dir === dir)) return undefined;
  return [...current, { dir, grantedAt: now }];
}

/** The folders a thread doc grants (absent reads as none). */
export function grantedDirs(doc: Pick<ThreadDoc, "outsideReadGrants">): string[] {
  return (doc.outsideReadGrants ?? []).map((grant) => grant.dir);
}

/** The real form of an absolute folder, or its normalized form when it does not exist. */
export async function realDir(dir: string): Promise<string> {
  return realpath(dir).catch(() => resolve(dir));
}

/** The continuation message sent after a decision. */
export function decisionText(decision: "allow" | "deny", dir: string): string {
  return decision === "allow" ? `Allowed reading ${dir}.` : `Denied reading ${dir}.`;
}
