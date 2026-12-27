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
 *
 * A lead below the head moves the same way and stays a lead: what its children finish from then on
 * lands on its branch.
 *
 * A head moves the same way after the user chose "Own worktree" (`build-choice/propose-build.ts`),
 * and stays a lead. The agents of a split approved with that choice are drafts until it moved.
 *
 * A node with an open question moves too, so its answer reaches the session that can write. The
 * message would wake it before that answer, so it goes before the node's next message instead.
 *
 * The user moves a node with {@link Editing.moveNow}, the head too. That starts no turn: the note
 * about the new folder goes before the node's next message.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { Logger } from "pino";
import { z } from "zod";
import type { SessionId } from "@/features/harness/port/ids";
import { err, ok, type Result } from "@/features/harness/port/result";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { Store } from "@/features/store/store";
import { startRepo } from "../build-choice/checkout";
import type { CardStore } from "../cards/card-store";
import type { NodeWaits } from "../cards/node-waits";
import type { ChildNotes } from "../children/child-notes";
import { isAwaited } from "../children/child-state";
import { type Child, isStarted } from "../children/settle";
import { canopyNote } from "../messages/node-texts";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { NodeFolders } from "../sessions/node-folders";
import type { NodeOutbox } from "../sessions/node-outbox";
import {
  type ForkSessionFailure,
  type NodeSessions,
  SESSION_BUSY,
} from "../sessions/node-sessions";
import { defineNodeTool, type NodeTool, toolError, toolText } from "../tools/define-tool";
import type { EnsureWorktreeResult, Worktrees } from "../worktrees/worktrees";

/**
 * - `none`: no move waits.
 * - `waiting`: the node works, or the user stopped it; the end of its next turn moves it.
 * - `told`: the node moved, or could not; a message for it waits in the outbox.
 */
export type MoveResult = "none" | "waiting" | "told";

/** `not_discuss`: only an open node that does not build yet moves. */
export type MoveRefusal =
  { readonly kind: "not_discuss" } | { readonly kind: "unsupported"; readonly reason: string };

/** `session_busy`: a turn or background work runs. */
export type MoveFailure =
  | MoveRefusal
  | {
      readonly kind: Exclude<ForkSessionFailure["kind"], "unsupported">;
      readonly message: string;
    };

export interface Editing {
  readonly tool: NodeTool;
  /** Why the node cannot move into a worktree of its own; undefined when it can. */
  refusal(threadId: ThreadId): MoveRefusal | undefined;
  /** Puts the move on record. `moveIfPending` does it when the node is quiet. */
  request(threadId: ThreadId): void;
  isPending(threadId: ThreadId): boolean;
  /** Call it when the node may be quiet, before deciding that it is done. */
  moveIfPending(threadId: ThreadId): Promise<MoveResult>;
  /**
   * Moves a quiet node now, without starting a turn. One that fails stays a discuss node. Call it
   * inside the outbox's `between`.
   */
  moveNow(threadId: ThreadId): Promise<Result<void, MoveFailure>>;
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
  cards,
  waits,
  log,
  now = Date.now,
}: {
  store: Store;
  records: ThreadRecords;
  registry: HarnessRegistry;
  worktrees: Pick<Worktrees, "ensure">;
  folders: Pick<NodeFolders, "above">;
  sessions: Pick<NodeSessions, "ensureSession" | "forkSession" | "isQuiet">;
  outbox: Pick<NodeOutbox, "post" | "postRider" | "between">;
  notes: Pick<ChildNotes, "count">;
  cards: Pick<CardStore, "list" | "withdrawCard">;
  waits: Pick<NodeWaits, "isParked">;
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
  async function cut(node: ThreadRecord): Promise<EnsureWorktreeResult> {
    const above = await folders.above(node);
    if (!above.ok) return { kind: "failed", message: above.error };
    const base = above.value?.branch ?? undefined;
    const kind = node.parentId === null ? "build" : "edit";
    return worktrees.ensure({ threadId: node.id, kind, base });
  }

  const startedNode = (threadId: ThreadId): Child | undefined => {
    const thread = records.getThread(threadId);
    if (thread === undefined || !isStarted(thread)) return undefined;
    return records.getTree(thread.treeId)?.closed === null ? thread : undefined;
  };

  /** The open node that only reads: a discuss node, or a lead in discuss mode, the head too. */
  const movable = (threadId: ThreadId): ThreadRecord | undefined => {
    const thread = records.getThread(threadId);
    if (thread?.parentId !== null) {
      const child = startedNode(threadId);
      if (child === undefined) return undefined;
      const does = child.role === "lead" ? child.mode : child.role;
      return does === "discuss" ? child : undefined;
    }
    const isOpen = records.getTree(thread.treeId)?.closed === null;
    return isOpen && thread.mode === "discuss" ? thread : undefined;
  };

  function refusal(threadId: ThreadId): MoveRefusal | undefined {
    const node = movable(threadId);
    if (node === undefined) return { kind: "not_discuss" };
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

  /** The agents that wait for the head's move: approved with it, and not started. */
  const approvedWith = (head: ThreadRecord, asked: number): ThreadRecord[] =>
    head.parentId === null
      ? records
          .listThreads({ treeId: head.treeId, archived: true })
          .filter(
            (each) =>
              isAwaited(each) &&
              each.parentId === head.id &&
              each.lifecycle === "draft" &&
              each.createdAt >= asked,
          )
      : [];
  const titles = (threads: readonly ThreadRecord[]): string =>
    threads.map(({ title }) => `"${title}"`).join(", ");

  /** Wakes the node, unless a question of its own is open: then its answer brings the text. */
  function tellMoved(message: { key: string; threadId: ThreadId; text: string }): void {
    if (waits.isParked(message.threadId)) outbox.postRider(message);
    else outbox.post(message);
  }

  function giveUp(node: ThreadRecord, asked: number, problem: string): MoveResult {
    const threadId = node.id;
    const isHead = node.parentId === null;
    const next = isHead
      ? "Tell the user. Call `propose_build` again when they want to try again or choose another " +
        "place, or `propose_children` for a split."
      : "Call `start_editing` to try again, or describe the change in your report.";
    log.warn({ threadId, problem }, "a node did not move into a worktree of its own");
    return records.batch((): MoveResult => {
      forget(threadId);
      // Nothing was cut, so the user chooses again.
      if (isHead) records.updateTree({ id: node.treeId, patch: { buildChoice: null } });
      const agents = approvedWith(node, asked);
      if (agents.length > 0) {
        records.deleteThreads({ treeId: node.treeId, ids: agents.map(({ id }) => id) });
      }
      const lost =
        agents.length === 0 ? "" : ` These agents did not start and are gone: ${titles(agents)}.`;
      tellMoved({
        key: `move-failed:${threadId}:${asked}`,
        threadId,
        text: canopyNote(
          `You did not get a worktree of your own: ${problem}\n\nYou still cannot change ` +
            `files.${lost} ${next}`,
        ),
      });
      return "told";
    });
  }

  /** A lead that moves still leads. */
  const roleAfter = ({ role }: ThreadRecord): ThreadRecord["role"] =>
    role === "lead" ? "lead" : "build";

  /** Puts the node on its new session, with what tells it about its folder. False: it is gone. */
  function settleIn(node: ThreadRecord, sessionId: SessionId | null, tell: () => void): boolean {
    return records.batch(() => {
      // Removed, or its tree closed, while the harness copied the session.
      if (movable(node.id) === undefined) return false;
      records.updateThread({
        id: node.id,
        patch: { mode: "build", sessionId, role: roleAfter(node) },
      });
      if (node.parentId === null) {
        records.updateTree({ id: node.treeId, patch: { buildChoice: "own_worktree" } });
        // The user can move the head themselves while its card is open.
        for (const { card, state } of cards.list({ threadId: node.id })) {
          if (card.kind === "build" && state.kind === "open") cards.withdrawCard(card.id);
        }
      }
      forget(node.id);
      tell();
      return true;
    });
  }

  async function moveNow(threadId: ThreadId): Promise<Result<void, MoveFailure>> {
    const refused = refusal(threadId);
    if (refused !== undefined) return err(refused);
    const node = movable(threadId);
    if (node === undefined) return err({ kind: "not_discuss" });
    const isHead = node.parentId === null;
    if (node.sessionId !== null) {
      // Before a worktree is cut. A harness that cannot be asked is not a busy node.
      const session = await sessions.ensureSession(threadId);
      if (!session.ok) return session;
      const { harness, sessionId } = session.value;
      const activity = await harness.activity({ sessionId });
      if (!activity.ok) {
        return err({
          kind: "session_gone",
          message: "The harness does not know this node's session.",
        });
      }
      if (activity.value.kind !== "idle") {
        return err({ kind: "session_busy", message: SESSION_BUSY.message });
      }
    }
    const tree = isHead ? records.getTree(node.treeId) : undefined;
    if (tree !== undefined && node.worktreePath === null) {
      // It starts from the branch the user has checked out (BU-9).
      records.updateTree({ id: tree.id, patch: { base: await startRepo(tree.repo) } });
    }
    const folder = await cut(node);
    if (folder.kind === "failed") return err({ kind: "worktree_failed", message: folder.message });
    if (node.sessionId === null) {
      // It has said nothing yet: its first session starts in the worktree.
      return settleIn(node, null, () => {}) ? ok(undefined) : err({ kind: "not_discuss" });
    }
    const forked = await sessions.forkSession({
      source: threadId,
      node: { threadId, role: roleAfter(node), isHead },
      cwd: folder.path,
    });
    if (!forked.ok) {
      const { kind, message } = forked.error;
      return err(kind === "unsupported" ? { kind, reason: message } : { kind, message });
    }
    const { sessionId } = forked.value;
    const isMoved = settleIn(node, sessionId, () =>
      outbox.postRider({
        key: `moved:${threadId}:${sessionId}`,
        threadId,
        text: canopyNote(
          `You are now in your own worktree \`${folder.path}\`, on branch ` +
            `\`${folder.branch}\`. You can change files here, and only here. Commit your changes on ` +
            "your branch. Uncommitted files of the folder you worked in before are not here." +
            (isHead ? "" : " Call `report` when you are done."),
        ),
      }),
    );
    return isMoved ? ok(undefined) : err({ kind: "not_discuss" });
  }

  async function move(threadId: ThreadId): Promise<MoveResult> {
    const asked = requestedAt(threadId);
    if (asked === undefined) return "none";
    const isHead = records.getThread(threadId)?.parentId === null;
    const node = isHead ? movable(threadId) : startedNode(threadId);
    if (node === undefined) return "none";
    // Moving sends a message, which would run a node the user stopped. A head moves because the user
    // just chose it.
    if (!isHead && notes.count(threadId, "aborted") > 0) return "waiting";
    if (!(await sessions.isQuiet(threadId))) return "waiting";
    const folder = await cut(node);
    if (folder.kind === "failed") return giveUp(node, asked, folder.message);
    const forked = await sessions.forkSession({
      source: threadId,
      node: { threadId, role: roleAfter(node), isHead },
      cwd: folder.path,
    });
    if (!forked.ok) {
      if (forked.error.kind === "session_busy") return "waiting";
      return giveUp(node, asked, forked.error.message);
    }
    const { sessionId } = forked.value;
    const agents = approvedWith(node, asked);
    const next =
      agents.length === 0
        ? "Go on with the change you started, and commit it on your branch."
        : `The user approved the split: ${titles(agents)} start now, and their work lands on ` +
          "your branch. Each reports back when it is done or needs you. End your turn to wait.";
    const isMoved = settleIn(node, sessionId, () =>
      tellMoved({
        key: `moved:${threadId}:${sessionId}`,
        threadId,
        text: canopyNote(
          `You are now in your own worktree \`${folder.path}\`, on branch ` +
            `\`${folder.branch}\`. You can change files here, and only here. ${next}` +
            (isHead
              ? " Uncommitted files of the project folder are not here."
              : " Call `report` when you are done."),
        ),
      }),
    );
    return isMoved ? "told" : "none";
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
          return toolError(
            node?.mode === "build"
              ? "You already have a worktree of your own: change files there."
              : "Only an open node below the HEAD that cannot change files yet starts editing.",
          );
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
    isPending: (threadId) => requestedAt(threadId) !== undefined,
    moveNow,
    async moveIfPending(threadId) {
      const thread = records.getThread(threadId);
      if (thread === undefined || requestedAt(threadId) === undefined) return "none";
      // Between two messages: one sent while the session is copied would stay in the old one.
      return outbox.between(thread.treeId, () => move(threadId));
    },
  };
}
