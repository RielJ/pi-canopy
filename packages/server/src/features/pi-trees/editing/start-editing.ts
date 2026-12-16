/**
 * Discuss-edit on the pi engine (option1-rewrite.md slice 38, SP8). A Discuss child (sub-head,
 * helper, plain discuss) reads in its parent's folder, where a write would land in the parent's
 * work. To change files it calls `start_editing`:
 *
 * 1. The tool cuts the node its own worktree and branch from the nearest git above it, like a build
 *    child's (`cutNodeWorktree`), and tells the model to end its turn. The node's `pi.git` doc now
 *    names a worktree that is not its folder yet: a move is pending.
 * 2. When the turn ends, {@link moveIfPending} closes the session, points the node's row at the
 *    worktree, and queues a note that continues the work. pi cannot change a live session's cwd.
 * 3. The note opens the node again. Its row says to fork the old session file into the worktree
 *    under the same pi session id (`sessionSource`), so the prompt cache and the node's id stay.
 *    pi tells the model its new cwd on the next prompt (SP8). The old file stays as it was.
 *
 * From then on the node's folder is its own worktree, so its policy lets it write
 * (`piNodeTooling`), and it lands on its parent's branch when it is done, like a build child.
 */
import type { ThreadRole } from "@pi-canopy/shared/threads/thread-role";
import { z } from "zod";
import { enqueueDeliveries } from "@/features/engine/outbox/outbox";
import type { TreeReader } from "@/features/engine/ports/tree-store";
import {
  type CanopyTool,
  defineCanopyTool,
  toolError,
  toolText,
} from "@/features/engine/tools/canopy-tool";
import type { Store } from "@/features/store/open-store";
import type { NodeRow, TreeRows } from "../tree-rows";
import { gitKey, PiGitDocs, type PiNodeGit } from "../worktrees/node-git";
import { cutNodeWorktree, nearestGit } from "../worktrees/node-worktree";

export const START_EDITING_TOOL_NAME = "start_editing";

/** Children that read in their parent's folder and may move into a worktree of their own. */
export const EDITING_ROLES: ReadonlySet<ThreadRole> = new Set<ThreadRole>([
  "sub_head",
  "helper",
  "plain_discuss",
]);

export function createStartEditingTool({
  rows,
  dataDir,
}: {
  readonly rows: Pick<TreeRows, "node">;
  /** Worktrees go under `<dataDir>/worktrees`. */
  readonly dataDir: string;
}): CanopyTool {
  return defineCanopyTool({
    name: START_EDITING_TOOL_NAME,
    label: "Start editing",
    description:
      "Discuss nodes only: you read in your parent's folder and cannot change files there. Call " +
      "this before your first write: canopy gives you your own git worktree and branch, then you " +
      "end your turn and continue there with write access. Your commits land on your parent's " +
      "branch when you are done.",
    args: z.object({}),
    // Cutting the worktree again finds the one already cut.
    replay: "safe",
    execute: async (_args, call, { store }) => {
      const row = rows.node(call.nodeId);
      if (row === undefined) return toolError(`unknown node ${call.nodeId}`);
      if (row.parentId === undefined || !EDITING_ROLES.has(row.role)) {
        return toolError(
          "Only a discuss node below the HEAD starts editing; you can write already.",
        );
      }
      const record = await store.node(row.id);
      if (record === undefined) return toolError(`node ${row.id} is not in a tree`);
      const own = await store.read(PiGitDocs, gitKey(record.treeId, row.id));
      if (own?.worktree !== undefined) {
        return own.worktree.path === row.cwd
          ? toolText(`You already edit in your worktree ${own.worktree.path}.`)
          : toolText(ready(own));
      }
      const from = await nearestGit(store, record.treeId, row.parentId);
      if (from === undefined) {
        return toolError(
          "Your folder is not in a git repository canopy tracks, so it cannot give you a worktree. " +
            "Describe the change in your report instead.",
        );
      }
      try {
        await cutNodeWorktree({ row, treeId: record.treeId, from, store, dataDir });
      } catch (error) {
        return toolError(error instanceof Error ? error.message : String(error));
      }
      const cut = await store.read(PiGitDocs, gitKey(record.treeId, row.id));
      return cut === undefined ? toolError("the worktree was not recorded") : toolText(ready(cut));
    },
  });
}

function ready(git: PiNodeGit): string {
  const where = git.worktree === undefined ? "" : ` ${git.worktree.path}`;
  const base = git.worktree === undefined ? "" : `, cut from ${git.worktree.base}`;
  return (
    `Your worktree${where} is ready on branch ${git.branch}${base}. End your turn now without ` +
    "writing anything: canopy moves your session there and sends you a message to continue."
  );
}

/** The note that resumes a node in its worktree. */
export function movedNote(git: PiNodeGit): string {
  const path = git.worktree?.path ?? "your worktree";
  return (
    `You are now in your own worktree ${path}, on branch ${git.branch}. You can write and edit ` +
    "files here. Continue the change you started; commit on your branch as you go. Report when done."
  );
}

/**
 * When `nodeId` asked for a worktree it is not in yet: closes its session, moves its row there and
 * queues the note that continues it. Returns false when no move was pending. Call it when the
 * node's turn ended, before deciding the node is done.
 *
 * A crash after the close and before the row moves leaves the move pending: the node's next idle
 * moves it. A crash after the row moved is finished by the node's next open (`reattach` opens a
 * node whose fork was never recorded).
 */
export async function moveIfPending({
  nodeId,
  rows,
  docs,
  store,
  close,
  now,
}: {
  readonly nodeId: string;
  readonly rows: Pick<TreeRows, "node" | "moveSession" | "setCwd">;
  readonly docs: TreeReader;
  readonly store: Store;
  readonly close: (nodeId: string) => Promise<void>;
  readonly now: () => number;
}): Promise<boolean> {
  const git = await pendingMove(rows.node(nodeId), docs);
  if (git?.worktree === undefined) return false;
  await close(nodeId);
  // Read again: the row may have moved while the session closed.
  const row = rows.node(nodeId);
  if ((await pendingMove(row, docs)) === undefined || row === undefined) return false;
  if (row.sessionFile === undefined) rows.setCwd(nodeId, git.worktree.path);
  else rows.moveSession(nodeId, { cwd: git.worktree.path, from: row.sessionFile });
  const at = now();
  store.transaction((tx) =>
    enqueueDeliveries(
      tx,
      [
        {
          nodeId,
          requestId: `moved:${nodeId}:${git.worktree?.path ?? ""}`,
          kind: "prompt",
          text: movedNote(git),
          whenBusy: "followUp",
        },
      ],
      at,
    ),
  );
  return true;
}

async function pendingMove(
  row: NodeRow | undefined,
  docs: TreeReader,
): Promise<PiNodeGit | undefined> {
  if (row === undefined) return undefined;
  const record = await docs.node(row.id);
  if (record === undefined) return undefined;
  const git = await docs.read(PiGitDocs, gitKey(record.treeId, row.id));
  return git?.worktree !== undefined && git.worktree.path !== row.cwd ? git : undefined;
}
