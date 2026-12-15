/**
 * Launch a pi tree (option1-rewrite.md slice 27): one `canopy.sqlite` transaction writes the tree,
 * its HEAD (node 1) and the outbox prompt that carries the brief. After the commit the dispatcher
 * delivers the prompt; the node runtime opens the HEAD's session on a tree host and pi runs it.
 * A crash before the commit leaves nothing; a crash after it leaves a pending prompt that the next
 * server sends.
 */
import type { ThreadRole } from "@pi-canopy/shared/threads/thread-role";
import { enqueueDeliveries } from "@/features/engine/outbox/outbox";
import type { NodeRow, TreeRow, TreeRows } from "../tree-rows";

/** The outbox request id of a tree's launch prompt; one per tree. */
export function launchRequestId(treeId: number): string {
  return `tree-launch:${treeId}`;
}

export interface PiTreeLaunch {
  readonly projectId: string;
  readonly title: string;
  /** The HEAD's first prompt. */
  readonly brief: string;
  /** The HEAD's working directory: the project's checkout or the feature branch's worktree. */
  readonly cwd: string;
  readonly role: ThreadRole;
}

export function launchPiTree({
  rows,
  launch,
  now = Date.now,
}: {
  rows: Pick<TreeRows, "createTree">;
  launch: PiTreeLaunch;
  now?: () => number;
}): { tree: TreeRow; head: NodeRow } {
  const { tree, root } = rows.createTree(
    {
      projectId: launch.projectId,
      engine: "pi",
      title: launch.title,
      root: { role: launch.role, title: launch.title, cwd: launch.cwd },
    },
    (tx, created) => {
      enqueueDeliveries(
        tx,
        [
          {
            nodeId: created.root.id,
            requestId: launchRequestId(created.tree.id),
            kind: "prompt",
            text: launch.brief,
          },
        ],
        now(),
      );
    },
  );
  return { tree, head: root };
}
