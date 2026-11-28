/**
 * Tree workflow U4a, the `finish()` side of landing: what a conflicted merge of the parent branch
 * records and tells the node. The git steps are in `feature-roots/merge/landing.ts`.
 *
 * A conflict leaves the node's worktree mid-merge. The node gets the conflicted files and the notes
 * of the nodes that changed them, resolves them, and calls `finish` again. That does not use its
 * gate retries. After {@link MAX_LANDING_RESOLUTIONS} failed resolutions the merge is aborted and
 * the parent decides.
 */
import { type LandingRecord, MAX_LANDING_RESOLUTIONS } from "@pi-canopy/shared/gate/gate";
import type { JournalStore } from "./journal-store";

/** The landing record after one more conflict in launch `requestId`. */
export function conflictLanding(input: {
  readonly prior: LandingRecord | undefined;
  readonly requestId: string;
  readonly branch: string;
  readonly files: readonly string[];
  readonly at: number;
}): LandingRecord {
  const before = input.prior?.requestId === input.requestId ? input.prior.conflicts : 0;
  const conflicts = before + 1;
  return {
    requestId: input.requestId,
    branch: input.branch,
    conflicts,
    files: [...input.files],
    // The first conflict is not a failed resolution; each one after it is.
    toParent: conflicts - 1 >= MAX_LANDING_RESOLUTIONS,
    at: input.at,
  };
}

/** A node that changed some of the conflicted files, from its journal note. */
export type ConflictOwner = {
  readonly nodeId: string;
  readonly title: string | undefined;
  readonly summary: string;
  readonly files: readonly string[];
};

/** The other nodes whose notes list a conflicted file, newest note first. */
export async function conflictOwners(input: {
  readonly journal: Pick<JournalStore, "query"> | undefined;
  readonly rootId: string;
  readonly nodeId: string;
  readonly files: readonly string[];
  readonly title: (nodeId: string) => Promise<string | undefined>;
}): Promise<ConflictOwner[]> {
  if (input.journal === undefined) return [];
  const wanted = new Set(input.files);
  const notes = await input.journal.query({ rootId: input.rootId, types: ["note"] });
  const latest = new Map<string, { summary: string; files: string[] }>();
  for (const entry of notes) {
    const { nodeId } = entry;
    if (entry.type !== "note" || nodeId === undefined || nodeId === input.nodeId) continue;
    const files = entry.note.filesChanged.filter((file) => wanted.has(file));
    // Oldest first, so a later note of the same node replaces an earlier one.
    latest.delete(nodeId);
    if (files.length > 0) latest.set(nodeId, { summary: entry.note.summary, files });
  }
  const owners = [...latest].toReversed();
  return Promise.all(
    owners.map(async ([nodeId, { summary, files }]) => ({
      nodeId,
      title: await input.title(nodeId),
      summary,
      files,
    })),
  );
}

function ownerLines(owners: readonly ConflictOwner[]): string {
  if (owners.length === 0) return "";
  const lines = owners.map(
    (owner) =>
      `- "${owner.title ?? owner.nodeId}" (thread:${owner.nodeId}) changed ${owner.files.join(", ")}: ${owner.summary}`,
  );
  return `\nNodes that changed them:\n${lines.join("\n")}`;
}

/** The `finish` result for a conflict the node resolves itself. */
export function conflictText(
  record: LandingRecord,
  owners: readonly ConflictOwner[],
  /** U4b: why the server did not settle a dependency-only conflict itself. */
  reason?: string,
): string {
  const left = MAX_LANDING_RESOLUTIONS + 1 - record.conflicts;
  return (
    `Merging the latest ${record.branch} into your worktree conflicted in: ${record.files.join(", ")}.` +
    (reason === undefined
      ? ""
      : `\nThe server merges dependency changes itself, but not here: ${reason}.`) +
    ownerLines(owners) +
    "\nThe merge is open in your worktree. Resolve those files, then call finish again; the server " +
    `commits the merge. This does not use your gate retries (${left} ${left === 1 ? "try" : "tries"} left).`
  );
}

/** The tail of the `finish` result when the parent takes over a conflict. */
export function conflictToParentText(record: LandingRecord): string {
  return (
    ` Merging the latest ${record.branch} still conflicts (${record.files.join(", ")}), so your ` +
    "work did not land. The merge was undone and your parent decides. Stop here."
  );
}
