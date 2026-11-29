/**
 * Tree-roles FR-DE4: where a Discuss node's edits land. Pure: the caller promotes the root first
 * (FR-DE2) and passes rows from the projection.
 */
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";

export type EditTargetDoc = Pick<
  ThreadDoc,
  "rootId" | "parentId" | "featureBranch" | "build" | "discussEdit"
>;

export type EditTarget =
  /** The feature HEAD edits its feature branch in place (FR-DE2, FR-R6): nothing lands. */
  | { readonly kind: "in_place"; readonly branch: string }
  /** The node edits its own branch, cut from and landing into `target`. */
  | { readonly kind: "branch"; readonly target: string }
  | { readonly kind: "none"; readonly reason: string };

/**
 * The branch of the nearest ancestor that has one (an edit branch or a build branch), or else the
 * root's feature branch. A HEAD (`threadId === rootId`) edits the feature branch itself.
 */
export function editTargetOf(input: {
  readonly threadId: string;
  readonly doc: EditTargetDoc;
  readonly lookup: (id: string) => EditTargetDoc | undefined;
}): EditTarget {
  const { threadId, doc, lookup } = input;
  const root = threadId === doc.rootId ? doc : lookup(doc.rootId);
  const featureBranch = root?.featureBranch;
  if (featureBranch === undefined) {
    return { kind: "none", reason: "This tree has no feature branch to edit." };
  }
  if (threadId === doc.rootId) return { kind: "in_place", branch: featureBranch };
  const seen = new Set<string>([threadId]);
  let parentId = doc.parentId;
  while (parentId !== null && parentId !== doc.rootId && !seen.has(parentId)) {
    seen.add(parentId);
    const parent = lookup(parentId);
    if (parent === undefined) break;
    const branch = parent.discussEdit?.branch ?? parent.build?.branch;
    if (branch !== undefined) return { kind: "branch", target: branch };
    parentId = parent.parentId;
  }
  return { kind: "branch", target: featureBranch };
}
