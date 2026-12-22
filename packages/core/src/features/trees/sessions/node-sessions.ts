/**
 * The one place that starts or re-attaches a node's harness session, with the prompt and the tools
 * of its role. Tool handlers are closures, so every attach passes them again.
 *
 * Where a session runs:
 * - a build node: its own `edit` worktree, cut from the branch of the nearest ancestor that has
 *   one, else from the tree's base branch;
 * - a head in build mode: its own `build` worktree;
 * - any other node: the folder of the nearest ancestor with a worktree, else the repo path.
 */
import type { HarnessId } from "@pi-canopy/shared/harness";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { Repo, ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import type { ModelRef } from "@pi-canopy/shared/threads/thread-requests";
import type { HarnessEventListener } from "@/features/harness/port/events";
import type { CanopyTool, Harness, Unsubscribe } from "@/features/harness/port/harness";
import type { SessionId } from "@/features/harness/port/ids";
import { err, ok, type Result } from "@/features/harness/port/result";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import { systemPromptFor } from "../roles/prompts";
import type { ThreadRole } from "../roles/roles";
import type { WorktreeKind } from "../worktrees/worktree-records";
import type { Worktrees } from "../worktrees/worktrees";

export type SessionFailure = {
  readonly kind: "no_thread" | "harness_unavailable" | "session_gone" | "worktree_failed";
  readonly message: string;
};

export type NodeSession = { readonly sessionId: SessionId; readonly harness: Harness };

export type NewHead = {
  readonly id: ThreadId;
  readonly title: string;
  readonly harness: HarnessId;
  readonly repo: Repo;
  readonly mode: ThreadMode;
  readonly model?: ModelRef;
};

export interface NodeSessions {
  /**
   * The node's session, ready for a delivery: attached when the thread has one, else started and
   * saved on the thread. One call at a time per node; a second caller gets the same answer.
   */
  ensureSession(threadId: ThreadId): Promise<Result<NodeSession, SessionFailure>>;
  /**
   * Starts a new tree's head. Its records are written after the session exists, so a start that
   * fails leaves no tree behind.
   */
  startHead(
    head: NewHead,
  ): Promise<Result<NodeSession & { readonly worktreePath: string | null }, SessionFailure>>;
  /**
   * True when the harness says the node's session runs no turn and no background work. False when
   * it cannot be asked: Pi also answers "unknown session" when its host does not open, and the
   * node's subagents can still run then.
   */
  isQuiet(threadId: ThreadId): Promise<boolean>;
  /** Stops the node's running turn; does nothing for a node without a session. */
  stopRun(threadId: ThreadId): Promise<void>;
  /** Drops the event subscriptions. */
  stop(): void;
}

/** The worktree a node owns; null when it works in an ancestor's folder or the repo. */
function ownWorktree(
  thread: Pick<ThreadRecord, "parentId" | "role" | "mode">,
): WorktreeKind | null {
  if (thread.parentId === null) return thread.mode === "build" ? "build" : null;
  return thread.role === "build" ? "edit" : null;
}

export function createNodeSessions({
  records,
  registry,
  worktrees,
  toolsFor,
  onEvent,
}: {
  records: ThreadRecords;
  registry: HarnessRegistry;
  worktrees: Pick<Worktrees, "ensure">;
  toolsFor: (node: {
    readonly threadId: ThreadId;
    readonly role: ThreadRole;
    readonly isHead: boolean;
  }) => readonly CanopyTool[];
  /** Every event of a session this module started or attached. */
  onEvent?: (threadId: ThreadId, event: Parameters<HarnessEventListener>[0]) => void;
}): NodeSessions {
  const pending = new Map<ThreadId, Promise<Result<NodeSession, SessionFailure>>>();
  const watched = new Map<SessionId, Unsubscribe>();

  function harnessOf(id: HarnessId): Result<Harness, SessionFailure> {
    const harness = registry.get(id);
    return harness.ok
      ? harness
      : err({
          kind: "harness_unavailable",
          message: `The ${id} harness is not registered on this server.`,
        });
  }

  function watch(threadId: ThreadId, { sessionId, harness }: NodeSession): void {
    if (onEvent === undefined || watched.has(sessionId)) return;
    const subscribed = harness.subscribe({
      sessionId,
      listener: (event) => onEvent(threadId, event),
    });
    if (subscribed.ok) watched.set(sessionId, subscribed.value);
  }

  async function start(node: {
    readonly threadId: ThreadId;
    readonly role: ThreadRole;
    readonly isHead: boolean;
    readonly harness: Harness;
    readonly cwd: string;
    readonly model: ModelRef | undefined;
  }): Promise<Result<NodeSession, SessionFailure>> {
    const { harness, cwd, model, ...who } = node;
    const started = await harness.start({
      cwd,
      systemPrompt: systemPromptFor(who),
      tools: toolsFor(who),
      ...(model === undefined ? {} : { model }),
    });
    if (!started.ok) {
      return err({
        kind: "harness_unavailable",
        message: `${started.error.reason} ${started.error.fixHint}`,
      });
    }
    const session = { sessionId: started.value, harness };
    watch(node.threadId, session);
    return ok(session);
  }

  /** The thread's ancestors, its parent first. */
  function ancestors(thread: ThreadRecord): ThreadRecord[] {
    const found: ThreadRecord[] = [];
    let at = thread.parentId === null ? undefined : records.getThread(thread.parentId);
    while (at !== undefined) {
      found.push(at);
      at = at.parentId === null ? undefined : records.getThread(at.parentId);
    }
    return found;
  }

  /** The folder the node works in, created when it owns one and it is missing. */
  async function folderOf(
    thread: ThreadRecord,
    repo: Repo,
  ): Promise<Result<string, SessionFailure>> {
    const own = ownWorktree(thread);
    // A folder still on record is there: Close and cleanup clear the path when they remove one.
    if (own !== null && thread.worktreePath !== null) return ok(thread.worktreePath);
    let above: { readonly path: string; readonly branch: string | null } | undefined;
    for (const ancestor of ancestors(thread)) {
      const kind = ownWorktree(ancestor);
      if (kind === null) continue;
      const folder = await worktrees.ensure({ threadId: ancestor.id, kind });
      if (folder.kind === "failed")
        return err({ kind: "worktree_failed", message: folder.message });
      above = folder;
      break;
    }
    if (own === null) return ok(above?.path ?? repo.path);
    const folder = await worktrees.ensure({
      threadId: thread.id,
      kind: own,
      base: above?.branch ?? undefined,
    });
    return folder.kind === "failed"
      ? err({ kind: "worktree_failed", message: folder.message })
      : ok(folder.path);
  }

  async function ensure(threadId: ThreadId): Promise<Result<NodeSession, SessionFailure>> {
    const thread = records.getThread(threadId);
    const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
    if (thread === undefined || tree === undefined) {
      return err({ kind: "no_thread", message: `No thread ${threadId}.` });
    }
    const harness = harnessOf(tree.harness);
    if (!harness.ok) return harness;
    const cwd = await folderOf(thread, tree.repo);
    if (!cwd.ok) return cwd;
    const who = { threadId, role: thread.role, isHead: thread.parentId === null };

    if (thread.sessionId !== null) {
      const { sessionId } = thread;
      const attached = await harness.value.attach({ sessionId, tools: toolsFor(who) });
      if (!attached.ok) {
        return err({
          kind: "session_gone",
          message: `The ${tree.harness} harness does not know session ${sessionId}.`,
        });
      }
      const session = { sessionId, harness: harness.value };
      watch(threadId, session);
      return ok(session);
    }

    const session = await start({
      ...who,
      harness: harness.value,
      cwd: cwd.value,
      // An unset model inherits the head's (`run-settings.ts`).
      model: thread.runSettings.model ?? records.getThread(tree.id)?.runSettings.model,
    });
    if (session.ok) {
      records.updateThread({ id: threadId, patch: { sessionId: session.value.sessionId } });
    }
    return session;
  }

  function ensureSession(threadId: ThreadId): Promise<Result<NodeSession, SessionFailure>> {
    const running = pending.get(threadId);
    if (running !== undefined) return running;
    const next = ensure(threadId).finally(() => pending.delete(threadId));
    pending.set(threadId, next);
    return next;
  }

  return {
    ensureSession,

    async isQuiet(threadId) {
      // Attached again so its events arrive when it is still busy.
      const session = await ensureSession(threadId);
      if (!session.ok) return false;
      const { sessionId, harness } = session.value;
      const activity = await harness.activity({ sessionId });
      return activity.ok && activity.value.kind === "idle";
    },

    async startHead({ id, title, harness: harnessId, repo, mode, model }) {
      const harness = harnessOf(harnessId);
      if (!harness.ok) return harness;
      let worktreePath: string | null = null;
      const kind = ownWorktree({ parentId: null, role: "lead", mode });
      if (kind !== null) {
        const folder = await worktrees.ensure({
          threadId: id,
          kind,
          context: { treeId: id, title, repo },
        });
        if (folder.kind === "failed") {
          return err({ kind: "worktree_failed", message: folder.message });
        }
        worktreePath = folder.path;
      }
      const session = await start({
        threadId: id,
        role: "lead",
        isHead: true,
        harness: harness.value,
        cwd: worktreePath ?? repo.path,
        model,
      });
      return session.ok ? ok({ ...session.value, worktreePath }) : session;
    },

    async stopRun(threadId) {
      const thread = records.getThread(threadId);
      const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
      if (tree === undefined || thread === undefined || thread.sessionId === null) return;
      const harness = harnessOf(tree.harness);
      // A session the harness does not know runs nothing.
      if (harness.ok) await harness.value.abort({ sessionId: thread.sessionId });
    },

    stop() {
      for (const unsubscribe of watched.values()) unsubscribe();
      watched.clear();
    },
  };
}
