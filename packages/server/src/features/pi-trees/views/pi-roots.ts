/**
 * Pi trees in `GET /roots` (option1-rewrite.md slice 39): one `RootSummary` per tree with a HEAD,
 * so the web's picker, Close, and Merge into base / Clean up controls work on pi trees as they do on
 * thread trees.
 *
 * Statuses come from the pi graph (`pi-projection.ts`), so a root's counts match its canvas. A
 * feature tree (its HEAD has a git doc with `mergeInto`) carries the feature view: branch, base,
 * merge state and progress, from the HEAD's git doc and the tree's `pi.feature` doc.
 */
import type { FeatureRootView, GraphNode, RootSummary } from "@pi-canopy/shared/api/views";
import type { PiFeature } from "../graft/pi-graft";
import type { TreeRows } from "../tree-rows";
import type { PiNodeGit } from "../worktrees/node-git";
import type { PiGraph } from "./pi-projection";

export interface PiRootReaders {
  /** The HEAD's git doc, by root id. */
  readonly git: (rootId: string) => PiNodeGit | undefined;
  /** The tree's merge state, by root id; undefined before the first merge. */
  readonly feature: (rootId: string) => PiFeature | undefined;
  /** The driver thread that launched the tree, by root id; undefined when none did. */
  readonly driver?: (rootId: string) => string | undefined;
}

const SHORT_SHA = 7;

function featureView(
  git: PiNodeGit,
  doc: PiFeature | undefined,
  progress: FeatureRootView["progress"],
  of: string | undefined,
): FeatureRootView | undefined {
  if (git.mergeInto === undefined) return undefined;
  return {
    ...(of === undefined ? {} : { of }),
    branch: git.branch,
    base: git.mergeInto,
    mergeState: doc?.mergeState ?? "none",
    ...(doc?.conflictFiles === undefined ? {} : { conflictFiles: [...doc.conflictFiles] }),
    ...(doc?.cleanup === undefined ? {} : { cleanup: doc.cleanup }),
    progress,
  };
}

/** The HEAD excluded: done and dropped by status, needs-you by status. */
function progressOf(members: readonly GraphNode[]): FeatureRootView["progress"] {
  let done = 0;
  let total = 0;
  let needsYou = 0;
  let dropped = 0;
  for (const node of members) {
    if (node.kind === "head") continue;
    if (node.status.kind === "dropped") {
      dropped += 1;
      continue;
    }
    total += 1;
    if (node.status.kind === "done") done += 1;
    if (node.status.kind === "needs_you") needsYou += 1;
  }
  return { done, total, needsYou, ...(dropped > 0 ? { dropped } : {}) };
}

/** Every pi tree with a HEAD, of `projectId` when set. Unsorted: the caller merges and sorts. */
export function piRootSummaries(
  rows: Pick<TreeRows, "trees" | "nodes">,
  graph: PiGraph,
  readers: PiRootReaders,
  { projectId }: { readonly projectId?: string | undefined } = {},
): RootSummary[] {
  const summaries: RootSummary[] = [];
  for (const tree of rows.trees()) {
    if (projectId !== undefined && tree.projectId !== projectId) continue;
    const nodes = rows.nodes(tree.id);
    const head = nodes.find((node) => node.nodeNo === 1);
    if (head === undefined) continue;
    const members = nodes.flatMap((node) => {
      const shown = graph.nodes.get(node.id);
      return shown === undefined ? [] : [shown];
    });
    const statusCounts: RootSummary["statusCounts"] = {};
    let lastActivityAt = tree.createdAt;
    for (const member of members) {
      statusCounts[member.status.kind] = (statusCounts[member.status.kind] ?? 0) + 1;
      lastActivityAt = Math.max(lastActivityAt, member.lastActivityAt);
    }
    const git = readers.git(head.id);
    const feature =
      git === undefined
        ? undefined
        : featureView(
            git,
            readers.feature(head.id),
            progressOf(members),
            readers.driver?.(head.id),
          );
    const closed = graph.nodes.get(head.id)?.closed;
    const baseSha = git?.baseSha ?? "";
    summaries.push({
      id: head.id,
      title: tree.title,
      repo: {
        path: git?.repoPath ?? head.cwd ?? "",
        baseBranch: git?.mergeInto ?? git?.branch ?? "",
        baseSha,
      },
      ...(baseSha === "" ? {} : { baseShortSha: baseSha.slice(0, SHORT_SHA) }),
      createdAt: tree.createdAt,
      lastActivityAt,
      threadCount: nodes.length,
      statusCounts,
      projectId: tree.projectId,
      ...(feature === undefined ? {} : { feature }),
      ...(tree.archived ? { archived: true as const } : {}),
      ...(closed === undefined ? {} : { closed }),
    });
  }
  return summaries;
}
