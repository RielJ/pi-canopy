import type { ThreadDoc } from "./thread-doc";

/**
 * Tree-roles FR-RL1: the one answer to "what does this node do in its tree?". Every gate, tool
 * offer and prompt condition reads it; no other role predicate exists. Computed live, never stored.
 *
 * - `improve_head`: the Improve root. It holds drivers and runs no turns of its own.
 * - `driver`: a side quest directly under the Improve root of a project.
 * - `feature_head`: a HEAD-led root, an Improve feature HEAD or a promoted root.
 * - `plain_root`: any other root.
 * - `sub_head`: a Discuss node a plan launched under the HEAD or under another sub-head.
 * - `helper`: any other Discuss node under a `feature_head` root (manual forks, side quests, added
 *   branches, Discuss nodes under a Build node).
 * - `feature_build`: a Build node under a `feature_head` root.
 * - `plain_discuss`: a Discuss node under a `plain_root` or under the Improve root that is not a
 *   driver, such as a fork of a driver.
 * - `plain_build`: a Build node outside a HEAD-led tree. Starting one promotes the root (FR-R2), so
 *   it only exists on rows from before promotion and under the Improve root.
 */
export type ThreadRole =
  | "improve_head"
  | "driver"
  | "feature_head"
  | "plain_root"
  | "sub_head"
  | "helper"
  | "feature_build"
  | "plain_discuss"
  | "plain_build";

export const THREAD_ROLES = [
  "improve_head",
  "driver",
  "feature_head",
  "plain_root",
  "sub_head",
  "helper",
  "feature_build",
  "plain_discuss",
  "plain_build",
] as const satisfies readonly ThreadRole[];

/** The row fields a role depends on. */
export type RoleDoc = Pick<
  ThreadDoc,
  | "kind"
  | "mode"
  | "rootId"
  | "parentId"
  | "planId"
  | "system"
  | "lead"
  | "projectId"
  | "featureOf"
  | "featureBranch"
  | "repo"
  | "chain"
>;

/** Reads a row by id; the projection's `thread(id)?.doc` on the server. */
export type RoleLookup = (id: string) => RoleDoc | undefined;

/**
 * FR-C1 and tree-roles FR-R7: a root leads its own tree when it has `lead: "head"`. A root from
 * before `lead` that has `featureOf` and `featureBranch` reads as HEAD-led: the driver-led model
 * is gone. Pass a root's doc.
 */
export function isHeadLed(
  root: Pick<ThreadDoc, "lead" | "featureOf" | "featureBranch" | "kind">,
): boolean {
  if (root.kind !== "head") return false;
  return root.lead === "head" || (root.featureOf !== undefined && root.featureBranch !== undefined);
}

function rootRole(root: RoleDoc): ThreadRole {
  if (root.system === "improve") return "improve_head";
  return isHeadLed(root) ? "feature_head" : "plain_root";
}

// Deeper than any real tree; stops a corrupt parent cycle.
const MAX_DEPTH = 64;

/** The role of `doc`. `lookup` resolves its root and ancestors. */
export function threadRole(doc: RoleDoc, lookup: RoleLookup): ThreadRole {
  if (doc.kind === "head") return rootRole(doc);
  const root = lookup(doc.rootId);
  const rootKind = root === undefined ? "plain_root" : rootRole(root);
  if (rootKind === "improve_head") {
    if (doc.mode === "build") return "plain_build";
    const driver =
      doc.kind === "side_quest" && doc.parentId === doc.rootId && root?.projectId !== undefined;
    return driver ? "driver" : "plain_discuss";
  }
  if (rootKind === "plain_root") return doc.mode === "build" ? "plain_build" : "plain_discuss";
  if (doc.mode === "build") return "feature_build";
  return isSubHead(doc, lookup, 0) ? "sub_head" : "helper";
}

/** A planned Discuss node whose parent is the HEAD or a sub-head (FR-RL1). */
function isSubHead(doc: RoleDoc, lookup: RoleLookup, depth: number): boolean {
  if (doc.mode !== "discuss" || doc.planId === undefined || doc.parentId === null) return false;
  if (depth > MAX_DEPTH) return false;
  if (doc.parentId === doc.rootId) return true;
  const parent = lookup(doc.parentId);
  if (parent === undefined || parent.kind === "head") return false;
  return isSubHead(parent, lookup, depth + 1);
}

/** The role of thread `threadId`, or undefined when there is no such row. */
export function threadRoleById(threadId: string, lookup: RoleLookup): ThreadRole | undefined {
  const doc = lookup(threadId);
  return doc === undefined ? undefined : threadRole(doc, lookup);
}

/**
 * A node's role and whether its Discuss runs get `write`, `edit` and `bash` (tree-roles FR-DE1,
 * FR-DE10). `agentFor` needs both; the role alone cannot tell a `plain_discuss` under a plain root
 * (edits) from one under the Improve root (none).
 */
export type AgentRole = { readonly role: ThreadRole; readonly edits: boolean };

const EDIT_ROLES: ReadonlySet<ThreadRole> = new Set<ThreadRole>([
  "feature_head",
  "plain_root",
  "sub_head",
  "helper",
  "plain_discuss",
]);

/**
 * {@link threadRole} plus FR-DE10: no edit tools under the Improve root or without a repository.
 * A chained root is never promoted (FR-R2a), so its tree has no feature branch for edits to land in.
 */
export function agentRole(doc: RoleDoc, lookup: RoleLookup): AgentRole {
  const role = threadRole(doc, lookup);
  const root = doc.kind === "head" ? doc : lookup(doc.rootId);
  const edits =
    EDIT_ROLES.has(role) &&
    root?.repo !== undefined &&
    root.chain === undefined &&
    rootRole(root) !== "improve_head";
  return { role, edits };
}

/** Roles that lead part of a HEAD-led tree: they edit it and judge their children (FR-L2). */
export function leadsTree(role: ThreadRole | undefined): boolean {
  return role === "feature_head" || role === "sub_head";
}

/** Roles of nodes inside a HEAD-led tree below its HEAD (tree workflow U7). */
export function inFeatureTree(role: ThreadRole | undefined): boolean {
  return role === "sub_head" || role === "helper" || role === "feature_build";
}
