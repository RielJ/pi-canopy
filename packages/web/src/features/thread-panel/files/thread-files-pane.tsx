import type { GraphSync } from "@/features/sync/graph-store";
import type { TreeNode } from "@pi-canopy/shared/contract/tree/tree";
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
  node: TreeNode | undefined;
  graph: GraphSync;
  onOpen: (file: DiffFile, node: TreeNode | undefined) => void;
}) {
  if (node?.mode !== "build") {
    return <HeadFilesPanel threadId={threadId} graph={graph} onOpen={onOpen} />;
  }
  return (
    <FilesPanel
      threadId={threadId}
      activityAt={node.lastActivityAt}
      onOpen={(file) => onOpen(file, node)}
    />
  );
}
