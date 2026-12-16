/**
 * Launch a pi tree (option1-rewrite.md slice 27): one `canopy.sqlite` transaction writes the tree,
 * its HEAD (node 1) and the outbox prompt that carries the brief. After the commit the dispatcher
 * delivers the prompt; the node runtime opens the HEAD's session on a tree host and pi runs it.
 * A crash before the commit leaves nothing; a crash after it leaves a pending prompt that the next
 * server sends.
 */
import type { ThreadRole } from "@pi-canopy/shared/threads/thread-role";
import { enqueueDeliveries } from "@/features/engine/outbox/outbox";
import type { DocsRepo } from "@/features/store/docs-repo";
import type { NodeRow, TreeRow, TreeRows } from "../tree-rows";
import { gitKey, PiGitDocs, type PiNodeGit } from "../worktrees/node-git";
import { driverKey, PiDriverDocs } from "../milestones/pi-milestones";

/** The outbox request id of a tree's launch prompt; one per tree. */
export function launchRequestId(treeId: number): string {
  return `tree-launch:${treeId}`;
}

export interface PiTreeLaunch {
  readonly projectId: string;
  readonly title: string;
  /** The HEAD's first prompt. Absent: the HEAD waits for the user's first message. */
  readonly brief?: string;
  /** The HEAD's working directory: the project's checkout or the feature branch's worktree. */
  readonly cwd: string;
  readonly role: ThreadRole;
  /**
   * The tree's git: the project's checkout and the branch the HEAD's build children start from
   * (a feature root's feature branch), and the branch the tree merges into. Without it the
   * children work in their parent's folder.
   */
  readonly git?: {
    readonly repoPath: string;
    readonly branch: string;
    readonly mergeInto?: string;
    readonly baseSha?: string;
  };
  /** The driver thread that launched the tree; its chat gets the tree's milestones. */
  readonly featureOf?: string;
}

export function launchPiTree({
  rows,
  docs,
  launch,
  now = Date.now,
}: {
  rows: Pick<TreeRows, "createTree">;
  docs: Pick<DocsRepo, "write">;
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
      if (launch.git !== undefined) {
        const { repoPath, branch, mergeInto, baseSha } = launch.git;
        const value: PiNodeGit = {
          repoPath,
          branch,
          ...(mergeInto === undefined || mergeInto === branch ? {} : { mergeInto }),
          ...(baseSha === undefined || baseSha === "" ? {} : { baseSha }),
        };
        docs.write(tx, PiGitDocs, gitKey(created.root.id, created.root.id), {
          value,
          expectedVersion: null,
        });
      }
      if (launch.featureOf !== undefined) {
        docs.write(tx, PiDriverDocs, driverKey(created.root.id), {
          value: { driverId: launch.featureOf },
          expectedVersion: null,
        });
      }
      if (launch.brief !== undefined) {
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
      }
    },
  );
  return { tree, head: root };
}
