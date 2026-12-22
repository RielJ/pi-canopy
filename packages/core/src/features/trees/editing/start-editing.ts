/**
 * A discuss node reads in the folder of a node above it, where a write would land in that node's
 * work. To change files it calls `start_editing`:
 *
 * 1. The call puts the move on record, cuts the node its own worktree and branch, and tells it to
 *    end its turn.
 * 2. When the node is quiet, {@link Editing.moveIfPending} forks its session into the worktree with
 *    the build role's prompt and tools, makes the node a build node, and posts the message that
 *    continues its work. A harness cannot change the folder of a live session.
 *
 * From then on it lands and is reminded like any build child. The move stays on record until its
 * last step commits, so a server that stopped in between does it at the next start.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { Logger } from "pino";
import { z } from "zod";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { Store } from "@/features/store/store";
import type { ChildNotes } from "../children/child-notes";
import { type Child, isStarted } from "../children/settle";
import type { ThreadRecords } from "../records/thread-records";
import type { NodeFolders } from "../sessions/node-folders";
import type { NodeOutbox } from "../sessions/node-outbox";
import type { NodeSessions } from "../sessions/node-sessions";
import { defineNodeTool, type NodeTool, toolError, toolText } from "../tools/define-tool";
import type { EnsureWorktreeResult, Worktrees } from "../worktrees/worktrees";

/**
 * - `none`: no move waits.
 * - `waiting`: the node works, or the user stopped it; the end of its next turn moves it.
 * - `told`: the node moved, or could not; a message for it waits in the outbox.
 */
export type MoveResult = "none" | "waiting" | "told";

/** `not_discuss`: only an open discuss node below the head moves. */
export type MoveRefusal =
  | { readonly kind: "not_discuss" }
  | { readonly kind: "unsupported"; readonly reason: string };

export interface Editing {
  readonly tool: NodeTool;
  /** Why the node cannot move into a worktree of its own; undefined when it can. */
  refusal(threadId: ThreadId): MoveRefusal | undefined;
  /** Puts the move on record. `moveIfPending` does it when the node is quiet. */
  request(threadId: ThreadId): void;
  /** Call it when the node may be quiet, before deciding that it is done. */
  moveIfPending(threadId: ThreadId): Promise<MoveResult>;
}

export function createEditing({
  store,
  records,
  registry,
  worktrees,
  folders,
  sessions,
  outbox,
  notes,
  log,
  now = Date.now,
}: {
  store: Store;
  records: ThreadRecords;
  registry: HarnessRegistry;
  worktrees: Pick<Worktrees, "ensure">;
  folders: Pick<NodeFolders, "above">;
  sessions: Pick<NodeSessions, "forkSession" | "isQuiet">;
  outbox: Pick<NodeOutbox, "post" | "between">;
  notes: Pick<ChildNotes, "count">;
  log: Logger;
  now?: () => number;
}): Editing {
  const { db } = store;
  /** When the node asked; undefined when no move waits. */
  const requestedAt = (threadId: ThreadId): number | undefined => {
    const at = db
      .prepare("SELECT requested_at FROM editing_moves WHERE thread_id = ?")
      .get(threadId)?.["requested_at"];
    return at === undefined ? undefined : Number(at);
  };
  const forget = (threadId: ThreadId): void => {
    db.prepare("DELETE FROM editing_moves WHERE thread_id = ?").run(threadId);
  };

  /** The node's own worktree. Cutting it again finds the one already cut. */
  async function cut(node: Child): Promise<EnsureWorktreeResult> {
    const above = await folders.above(node);
    if (!above.ok) return { kind: "failed", message: above.error };
    const base = above.value?.branch ?? undefined;
    return worktrees.ensure({ threadId: node.id, kind: "edit", base });
  }

  const startedNode = (threadId: ThreadId): Child | undefined => {
    const thread = records.getThread(threadId);
    if (thread === undefined || !isStarted(thread)) return undefined;
    return records.getTree(thread.treeId)?.closed === null ? thread : undefined;
  };

  function refusal(threadId: ThreadId): MoveRefusal | undefined {
    const node = startedNode(threadId);
    if (node?.role !== "discuss") return { kind: "not_discuss" };
    const tree = records.getTree(node.treeId);
    const capabilities = tree === undefined ? undefined : registry.capabilities(tree.harness);
    return capabilities?.ok === true && !capabilities.value.fork.on
      ? { kind: "unsupported", reason: capabilities.value.fork.reason }
      : undefined;
  }

  function request(threadId: ThreadId): void {
    db.prepare("INSERT OR IGNORE INTO editing_moves (thread_id, requested_at) VALUES (?, ?)").run(
      threadId,
      now(),
    );
  }

  function giveUp(threadId: ThreadId, asked: number, problem: string): MoveResult {
    log.warn({ threadId, problem }, "a node did not move into a worktree of its own");
    return records.batch((): MoveResult => {
      forget(threadId);
      outbox.post({
        key: `move-failed:${threadId}:${asked}`,
        threadId,
        text:
          `[canopy] You did not get a worktree of your own: ${problem}\n\nYou still cannot change ` +
          "files. Call `start_editing` to try again, or describe the change in your report.",
      });
      return "told";
    });
  }

  async function move(threadId: ThreadId): Promise<MoveResult> {
    const asked = requestedAt(threadId);
    if (asked === undefined) return "none";
    const node = startedNode(threadId);
    if (node === undefined) return "none";
    // Moving sends a message, which would run a node the user stopped.
    if (notes.count(threadId, "aborted") > 0) return "waiting";
    if (!(await sessions.isQuiet(threadId))) return "waiting";
    const folder = await cut(node);
    if (folder.kind === "failed") return giveUp(threadId, asked, folder.message);
    const forked = await sessions.forkSession({
      source: threadId,
      node: { threadId, role: "build", isHead: false },
      cwd: folder.path,
    });
    if (!forked.ok) {
      if (forked.error.kind === "session_busy") return "waiting";
      return giveUp(threadId, asked, forked.error.message);
    }
    const { sessionId } = forked.value;
    return records.batch((): MoveResult => {
      // Removed, or its tree closed, while the harness copied the session.
      if (startedNode(threadId) === undefined) return "none";
      records.updateThread({ id: threadId, patch: { role: "build", mode: "build", sessionId } });
      forget(threadId);
      outbox.post({
        key: `moved:${threadId}:${sessionId}`,
        threadId,
        text:
          `[canopy] You are now in your own worktree \`${folder.path}\`, on branch ` +
          `\`${folder.branch}\`. You can change files here, and only here. Go on with the change ` +
          "you started, and commit it on your branch. Call `report` when you are done.",
      });
      return "told";
    });
  }

  return {
    tool: defineNodeTool({
      name: "start_editing",
      description:
        "You read in a folder you share and cannot change files there. Call this before your " +
        "first change: canopy gives you a git worktree and a branch of your own. Then end your " +
        "turn; you continue there and can change files. Your work lands on the branch above you " +
        "when you are done.",
      args: z.strictObject({}),
      execute(_args, { threadId }) {
        const node = startedNode(threadId);
        const refused = refusal(threadId);
        if (refused?.kind === "unsupported") {
          return toolError(
            `You cannot move into a worktree: ${refused.reason} Describe the change in your ` +
              "report instead.",
          );
        }
        if (node === undefined || refused !== undefined) {
          return toolError("Only an open discuss node below the HEAD starts editing.");
        }
        request(threadId);
        return {
          ...toolText(
            "Canopy gives you a worktree of your own. End your turn now without changing any " +
              "file: canopy moves you there and sends you a message to continue.",
          ),
          afterCommit: async () => {
            const folder = await cut(node);
            // The move cuts it again, and tells the node when that fails too.
            if (folder.kind === "failed") {
              log.warn({ threadId, problem: folder.message }, "cutting a worktree failed");
            }
          },
        };
      },
    }),
    refusal,
    request,
    async moveIfPending(threadId) {
      const thread = records.getThread(threadId);
      if (thread === undefined || requestedAt(threadId) === undefined) return "none";
      // Between two messages: one sent while the session is copied would stay in the old one.
      return outbox.between(thread.treeId, () => move(threadId));
    },
  };
}
