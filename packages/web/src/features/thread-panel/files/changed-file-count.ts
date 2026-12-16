import type { GraphSync } from "@/features/sync/graph-store";
import type { TreeNode } from "@pi-canopy/shared/contract/tree/tree";
import { useQueries, useQuery, type UseQueryResult } from "@tanstack/react-query";
import { useMemo } from "react";
import { useStore } from "zustand";
import { parseDiff } from "./files-model";
import { buildNodesIn, descendantGroups } from "./head-files-model";
import { threadDiffQuery } from "./queries";

// Module level so its reference is stable: an inline `combine` returns a new array every render.
function patchesOf(results: readonly UseQueryResult<string>[]): readonly (string | undefined)[] {
  return results.map((result) => result.data);
}

function filesIn(patch: string | undefined): number {
  return patch === undefined ? 0 : parseDiff(patch).length;
}

/**
 * How many files the Files tab lists for a thread: a build node's own changes, or for a head or
 * Discuss thread the sum over its descendant build nodes. Uses the same queries as the tab, so
 * the tab opens from cache. `undefined` until the first diff loads.
 */
export function useChangedFileCount({
  threadId,
  node,
  graph,
}: {
  threadId: string;
  node: TreeNode | undefined;
  graph: GraphSync;
}): number | undefined {
  const isBuild = node?.mode === "build";
  const own = useQuery({
    ...threadDiffQuery({ threadId, activityAt: node?.lastActivityAt }),
    enabled: isBuild,
  });
  const nodes = useStore(graph.store, (state) => state.nodes);
  const builds = useMemo(
    () => (isBuild ? [] : buildNodesIn(descendantGroups(nodes.values(), threadId))),
    [isBuild, nodes, threadId],
  );
  const patches = useQueries({
    queries: builds.map((build) =>
      threadDiffQuery({ threadId: build.id, activityAt: build.lastActivityAt }),
    ),
    combine: patchesOf,
  });
  const ownCount = useMemo(
    () => (own.data === undefined ? undefined : filesIn(own.data)),
    [own.data],
  );
  const headCount = useMemo(
    () =>
      patches.every((patch) => patch === undefined)
        ? undefined
        : patches.reduce((sum: number, patch) => sum + filesIn(patch), 0),
    [patches],
  );
  return isBuild ? ownCount : headCount;
}
