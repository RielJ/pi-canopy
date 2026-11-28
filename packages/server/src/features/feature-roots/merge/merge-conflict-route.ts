/**
 * Tree workflow U8: who resolves a conflict between the tree and base (plan section 6).
 *
 * Each conflicted file goes to the node whose `owns` covers it most specifically. One `git merge <base>` resolves
 * every conflicted file at once, so one owner runs it: the owner of the most files (ties: the
 * owner of the first file). It is woken with every file and who owns each, so it keeps the other
 * owners' intent. The other owners get a notice, which never wakes a node. When no node owns any
 * file, nobody is woken and the conflict stays with you on the root.
 */
import { type TreeOwner, ownsHits } from "@/features/runs/owns-guard";

export type ConflictRoute =
  | { readonly kind: "user"; readonly files: readonly string[] }
  | {
      readonly kind: "node";
      /** The node that merges base and resolves every file. */
      readonly resolver: string;
      /** Each owner and its files, the resolver included. */
      readonly owners: ReadonlyMap<string, readonly string[]>;
      /** Files no node owns; the resolver resolves them too. */
      readonly unowned: readonly string[];
    };

export function routeConflict(
  files: readonly string[],
  owners: readonly TreeOwner[],
): ConflictRoute {
  // A file goes to its most specific owner: a node owning `src/c` before its area owning `src`.
  const deepestFirst = [...owners].sort((a, b) => b.path.length - a.path.length);
  const hits = ownsHits({ own: [], others: deepestFirst }, files);
  if (hits.length === 0) return { kind: "user", files: [...files] };
  const byOwner = new Map<string, string[]>();
  for (const hit of hits) byOwner.set(hit.ownerId, [...(byOwner.get(hit.ownerId) ?? []), hit.path]);
  let resolver = hits[0]?.ownerId ?? "";
  for (const [ownerId, owned] of byOwner) {
    if (owned.length > (byOwner.get(resolver)?.length ?? 0)) resolver = ownerId;
  }
  const owned = new Set(hits.map((hit) => hit.path));
  return {
    kind: "node",
    resolver,
    owners: byOwner,
    unowned: files.filter((file) => !owned.has(file)),
  };
}

/** The resolver's message: merge base, resolve, finish. */
export function resolverText(input: {
  readonly baseBranch: string;
  readonly route: Extract<ConflictRoute, { kind: "node" }>;
  readonly name: (nodeId: string) => string;
}): string {
  const { baseBranch, route, name } = input;
  const lines = [...route.owners].flatMap(([ownerId, files]) =>
    files.map((file) =>
      ownerId === route.resolver ? `- ${file} (yours)` : `- ${file} (owned by ${name(ownerId)})`,
    ),
  );
  lines.push(...route.unowned.map((file) => `- ${file} (no owner)`));
  return [
    `Merging the tree into ${baseBranch} conflicts. You resolve it for the whole tree:`,
    "",
    `1. In your worktree, run \`git merge ${baseBranch}\`.`,
    `2. Resolve these files. Keep both ${baseBranch}'s change and the tree's intent, and keep each owner's intent in its files:`,
    ...lines,
    "3. Run your accept commands, commit the merge, and call `finish`.",
    "",
    "Change nothing else.",
  ].join("\n");
}

/** A notice for an owner the resolver handles files for. */
export function ownerNoticeText(input: {
  readonly baseBranch: string;
  readonly files: readonly string[];
  readonly resolver: string;
}): string {
  return (
    `Merging the tree into ${input.baseBranch} conflicts in ${input.files.join(", ")}, which you ` +
    `own. ${input.resolver} merges ${input.baseBranch} and resolves it, keeping your intent.`
  );
}
