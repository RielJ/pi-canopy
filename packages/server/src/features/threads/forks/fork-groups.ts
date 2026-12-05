import {
  type ForkGroup,
  type ForksDoc,
  isSettledLifecycle,
} from "@pi-canopy/shared/threads/fork-group";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { ForkGroupProgress } from "../lifecycle/derive-status";

/**
 * A branch counts as settled when it is completed or dropped (`isSettledLifecycle`). A deleted or
 * missing row counts too: it can never settle on its own, and waiting on it would keep the group
 * open forever (the same reasoning as `isBlockingDependency`).
 */
export function isSettledBranch(doc: ThreadDoc | undefined): boolean {
  return doc === undefined || doc.deletedAt !== undefined || isSettledLifecycle(doc.lifecycle);
}

/** The group id for the parent's next group: unique, because a parent's groups are never removed. */
export function nextGroupId(parentId: string, doc: ForksDoc): string {
  return `fg-${parentId}-${doc.groups.length + 1}`;
}

/** The parent's open group (FR-7: at most one), or undefined. */
export function openGroup(doc: ForksDoc): ForkGroup | undefined {
  return doc.groups.find((group) => group.state === "open");
}

/**
 * FR-7: the open group of `doc`, creating an empty one anchored at `latestEntryId` when none is
 * open. Mutates `doc` (a commit draft) and returns the draft's group.
 */
export function ensureOpenGroup(
  doc: ForksDoc,
  input: { parentId: string; latestEntryId: string; now: number },
): ForkGroup {
  let group = openGroup(doc);
  if (group === undefined) {
    group = {
      id: nextGroupId(input.parentId, doc),
      anchorEntryId: input.latestEntryId,
      branchIds: [],
      state: "open",
      createdAt: input.now,
    };
    doc.groups.push(group);
    // The draft hands back its own proxy for the pushed value; mutate that one.
    group = doc.groups[doc.groups.length - 1] ?? group;
  }
  return group;
}

/**
 * FR-7: add `branchId` to the open group of `doc` ({@link ensureOpenGroup}). Mutates `doc` and
 * returns the group the branch joined. Idempotent: a branch already in the group is not added twice.
 */
export function joinOpenGroup(
  doc: ForksDoc,
  input: { parentId: string; branchId: string; latestEntryId: string; now: number },
): ForkGroup {
  const group = ensureOpenGroup(doc, input);
  if (!group.branchIds.includes(input.branchId)) group.branchIds.push(input.branchId);
  return group;
}

/** A split request on a parent's fork group (W10.4). */
export type SplitRef = { readonly groupId: string; readonly requestId: string };

/**
 * W10.4: the split still runs on its group: the group is the parent's open group and its `split`
 * still names the request. Cancel fork clears `split`, so a cancelled split fails this.
 */
export function splitStillRuns(doc: ForksDoc, split: SplitRef): boolean {
  const group = openGroup(doc);
  return (
    group?.id === split.groupId &&
    group.split?.state === "running" &&
    group.split.requestId === split.requestId
  );
}

/** Settled and total branches of a group (FR-8), and whether a split runs on it (W10.4). */
export function groupProgress(
  group: ForkGroup,
  rowOf: (id: string) => ThreadDoc | undefined,
): ForkGroupProgress {
  let settled = 0;
  for (const id of group.branchIds) if (isSettledBranch(rowOf(id))) settled += 1;
  return {
    settled,
    total: group.branchIds.length,
    splitting: group.split?.state === "running",
  };
}

/**
 * Tree workflow U1: settled and total of every descendant of `threadId`: the branches of all its
 * groups (open or settled), and theirs, recursively. Each thread counts once, so a doc that lists a
 * thread twice or loops cannot inflate the counts or walk forever.
 */
export function descendantProgress(
  threadId: string,
  groupsOf: (id: string) => ForksDoc | undefined,
  rowOf: (id: string) => ThreadDoc | undefined,
): { settled: number; total: number } {
  const ids = descendantIds(threadId, (id) => groupsOf(id)?.groups ?? []);
  const settled = ids.filter((id) => isSettledBranch(rowOf(id))).length;
  return { settled, total: ids.length };
}

/**
 * Every descendant of `threadId`: the branches of all its groups (open or settled), and theirs,
 * recursively. Each thread once, so a doc that lists a thread twice or loops cannot repeat it or
 * walk forever. `descendantProgress` counts these; the graph names the unsettled ones.
 */
export function descendantIds(
  threadId: string,
  groupsOf: (id: string) => readonly ForkGroup[],
): string[] {
  const seen = new Set<string>([threadId]);
  const stack = [threadId];
  const ids: string[] = [];
  for (let id = stack.pop(); id !== undefined; id = stack.pop()) {
    for (const group of groupsOf(id)) {
      for (const branchId of group.branchIds) {
        if (seen.has(branchId)) continue;
        seen.add(branchId);
        stack.push(branchId);
        ids.push(branchId);
      }
    }
  }
  return ids;
}

/** FR-9: the group is open, has at least one branch, and every branch has settled. */
export function shouldSettle(group: ForkGroup, rowOf: (id: string) => ThreadDoc | undefined) {
  if (group.state !== "open" || group.branchIds.length === 0) return false;
  return group.branchIds.every((id) => isSettledBranch(rowOf(id)));
}

/** W6.3: the branches Cancel fork drops, in group order. */
export function branchesToCancel(
  group: ForkGroup,
  rowOf: (id: string) => ThreadDoc | undefined,
): string[] {
  return group.branchIds.filter((id) => !isSettledBranch(rowOf(id)));
}
