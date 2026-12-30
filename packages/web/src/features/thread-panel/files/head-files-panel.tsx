import type { GraphSync } from "@/features/sync/graph-store";
import { tagAndTitle } from "@/features/threads/node-tag";
import { statusTone } from "@/features/threads/status-chip";
import { cn } from "@/lib/utils";
import type { TreeNode } from "@pi-canopy/shared/tree/tree";
import { useQueries, type UseQueryResult } from "@tanstack/react-query";
import { ChevronRightIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { useStore } from "zustand";
import { CHEVRON_SLOT, FileTreeView, indent, ROW } from "./files-panel";
import { parseDiff, type DiffFile } from "./files-model";
import {
  buildNodesIn,
  descendantGroups,
  groupsWithChanges,
  type NodeGroup,
} from "./head-files-model";
import { SHOWN_REFETCH_MS, threadDiffQuery } from "./queries";

/** SP-15: more sibling groups than this start collapsed. */
const OPEN_GROUPS_MAX = 3;

type FilesById = ReadonlyMap<string, readonly DiffFile[]>;

function countFiles(group: NodeGroup, filesById: FilesById): number {
  return group.children.reduce(
    (sum, child) => sum + countFiles(child, filesById),
    filesById.get(group.node.id)?.length ?? 0,
  );
}

function Groups({
  groups,
  filesById,
  depth,
  onOpen,
}: {
  groups: readonly NodeGroup[];
  filesById: FilesById;
  depth: number;
  onOpen: (file: DiffFile, node: TreeNode) => void;
}) {
  const startOpen = groups.length <= OPEN_GROUPS_MAX;
  return (
    <ul className="flex flex-col">
      {groups.map((group) => (
        <Group
          key={group.node.id}
          group={group}
          filesById={filesById}
          depth={depth}
          startOpen={startOpen}
          onOpen={onOpen}
        />
      ))}
    </ul>
  );
}

function Group({
  group,
  filesById,
  depth,
  startOpen,
  onOpen,
}: {
  group: NodeGroup;
  filesById: FilesById;
  depth: number;
  startOpen: boolean;
  onOpen: (file: DiffFile, node: TreeNode) => void;
}) {
  const [open, setOpen] = useState(startOpen);
  const files = filesById.get(group.node.id) ?? [];
  const count = countFiles(group, filesById);
  return (
    <li>
      <button
        type="button"
        className={ROW}
        style={indent(depth)}
        aria-expanded={open}
        onClick={() => setOpen((was) => !was)}
      >
        <span aria-hidden className={CHEVRON_SLOT}>
          <ChevronRightIcon
            className={cn("size-3.5 transition-transform duration-150", open && "rotate-90")}
          />
        </span>
        <span className="min-w-0 flex-1 truncate font-medium">{tagAndTitle(group.node)}</span>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {count} {count === 1 ? "file" : "files"}
        </span>
      </button>
      {open ? (
        <>
          {files.length === 0 ? null : (
            <FileTreeView
              files={files}
              depth={depth + 1}
              onOpen={(file) => onOpen(file, group.node)}
            />
          )}
          {group.children.length === 0 ? null : (
            <Groups
              groups={group.children}
              filesById={filesById}
              depth={depth + 1}
              onOpen={onOpen}
            />
          )}
        </>
      ) : null}
    </li>
  );
}

// Module level so its reference is stable: an inline `combine` re-runs, and returns a new array,
// on every render.
function diffResults(results: readonly UseQueryResult<string>[]) {
  return results.map((result) => ({ patch: result.data, failed: result.isError }));
}

/**
 * The Files tab of a head or Discuss thread (SP-15 to SP-17): one group per child node with that
 * node's changes, deeper nodes nested under their parent's group, nodes without changes left
 * out. A running node's diff follows its folder; the others refetch when their activity time moves.
 */
export function HeadFilesPanel({
  threadId,
  graph,
  onOpen,
}: {
  threadId: string;
  graph: GraphSync;
  onOpen: (file: DiffFile, node: TreeNode) => void;
}) {
  const nodes = useStore(graph.store, (state) => state.nodes);
  const groups = useMemo(() => descendantGroups(nodes.values(), threadId), [nodes, threadId]);
  const builds = useMemo(() => buildNodesIn(groups), [groups]);
  const diffs = useQueries({
    queries: builds.map((node) => ({
      ...threadDiffQuery({ threadId: node.id, activityAt: node.lastActivityAt }),
      refetchInterval: statusTone(node.status) === "running" ? SHOWN_REFETCH_MS : (false as const),
    })),
    combine: diffResults,
  });
  const filesById = useMemo(() => {
    const map = new Map<string, readonly DiffFile[]>();
    builds.forEach((node, index) => {
      const patch = diffs[index]?.patch;
      if (patch !== undefined) map.set(node.id, parseDiff(patch));
    });
    return map;
  }, [builds, diffs]);
  const shown = useMemo(
    () => groupsWithChanges(groups, (node) => (filesById.get(node.id)?.length ?? 0) > 0),
    [groups, filesById],
  );
  const failed = builds.filter((_, index) => diffs[index]?.failed === true);
  const loading = builds.some(
    (_, index) => diffs[index]?.patch === undefined && !diffs[index]?.failed,
  );

  return (
    <div className="flex flex-col gap-2">
      {failed.length === 0 ? null : (
        <p role="alert" className="px-2 text-small text-destructive">
          Couldn't load the changes of {failed.map(tagAndTitle).join(", ")}.
        </p>
      )}
      {shown.length > 0 ? (
        <Groups groups={shown} filesById={filesById} depth={0} onOpen={onOpen} />
      ) : loading ? (
        <p className="px-2 text-small text-muted-foreground">Loading…</p>
      ) : failed.length === 0 ? (
        <p className="px-2 text-small text-muted-foreground">No child has changed files yet</p>
      ) : null}
    </div>
  );
}
