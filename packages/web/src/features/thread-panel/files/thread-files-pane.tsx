import type { GraphSync } from "@/features/sync/graph-store";
import type { GraphNode } from "@pi-canopy/shared/api/views";
import { useThreadStats } from "../overview/queries";
import { FilesPanel } from "./files-panel";
import type { DiffFile } from "./files-model";
import { HeadFilesPanel } from "./head-files-panel";

/**
 * The Files tab for any thread: a build node lists its own changes (SP-14); a head or Discuss
 * thread lists its descendants', grouped by node (SP-15).
 */
export function ThreadFilesPane({
  threadId,
  node,
  graph,
  onOpen,
}: {
  threadId: string;
  node: GraphNode | undefined;
  graph: GraphSync;
  onOpen: (file: DiffFile, node: GraphNode | undefined) => void;
}) {
  const stats = useThreadStats({ threadId, activityAt: node?.lastActivityAt });
  if (node?.mode !== "build") {
    return <HeadFilesPanel threadId={threadId} graph={graph} onOpen={onOpen} />;
  }
  return (
    <FilesPanel
      threadId={threadId}
      activityAt={node.lastActivityAt}
      owns={stats.data?.owns}
      onOpen={(file) => onOpen(file, node)}
    />
  );
}
