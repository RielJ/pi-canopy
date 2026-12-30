/**
 * The one place that starts or re-attaches a node's harness session, with the prompt and the tools
 * of its role. Tool handlers are closures, so every attach passes them again. `node-folders.ts` says
 * where a session runs.
 */
import type { HarnessId } from "@pi-canopy/shared/harness";
import type { SessionSleepState } from "@pi-canopy/shared/threads/thread-summary";
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { CheckCommands } from "@pi-canopy/shared/project-setup/project-setup";
import type { Repo, ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import type { ModelRef, ThinkingLevel } from "@pi-canopy/shared/threads/thread-requests";
import type { Logger } from "pino";
import type { ApprovalDecision, ForkFailure } from "@/features/harness/port/capabilities";
import type { HarnessEventListener } from "@/features/harness/port/events";
import type {
  CanopyTool,
  Harness,
  SessionGuard,
  SessionProcess,
  Unsubscribe,
} from "@/features/harness/port/harness";
import type { AskId, EntryKey, SessionId } from "@/features/harness/port/ids";
import { err, ok, type Result } from "@/features/harness/port/result";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import { taskStartInstructions } from "../create/task-start-instructions";
import type { RunSettings } from "../records/run-settings";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import { systemPromptFor } from "../roles/prompts";
import { startAsTexts } from "../roles/start-as";
import { folderNotes } from "./folder-notes";
import type { ThreadRole } from "../roles/roles";
import { discardWorktree } from "../worktrees/discard-worktree";
import { usableFolders } from "../worktrees/scratch-folder";
import { ensureWorkFolder } from "../worktrees/work-folder-disk";
import type { Worktrees } from "../worktrees/worktrees";
import { type NodeFolders, ownWorktree } from "./node-folders";
import { guardFor } from "./node-guard";

/** A command that runs longer, like a dev server, holds nothing back. */
export const COMMAND_WAIT_MS = 60 * 60_000;

/**
 * How long commands of these ages can still hold something back: a missing report, the sleep of
 * their session, the removal of their folder. Zero when none does.
 */
export function commandWaitMs(ages: readonly number[]): number {
  return Math.max(0, COMMAND_WAIT_MS - Math.min(...ages));
}

export type SessionFailure = {
  readonly kind:
    | "no_thread"
    | "harness_unavailable"
    | "session_gone"
    | "worktree_failed"
    /** The harness does not run with the node's model or thinking level. */
    | "settings_refused";
  readonly message: string;
};

/** `message` is for the user. */
export type ForkSessionFailure = {
  readonly kind: SessionFailure["kind"] | "unsupported" | "session_busy" | "unknown_entry";
  readonly message: string;
};

export const SESSION_BUSY: ForkSessionFailure = {
  kind: "session_busy",
  message: "This node is working. Fork it when its turn has ended.",
};

export type NodeIdentity = {
  readonly threadId: ThreadId;
  readonly role: ThreadRole;
  readonly isHead: boolean;
};

export type NodeSession = { readonly sessionId: SessionId; readonly harness: Harness };

/** `worktreePath` null: the head works in the project folder. */
export type StartedHead = NodeSession & { readonly worktreePath: string | null };

/** The user's answer to a call the harness holds. */
export type HeldAnswer =
  /** `answer` null: the user declined, and the harness's ask ends as cancelled. */
  | { readonly kind: "ask"; readonly askId: AskId; readonly answer: string | null }
  | { readonly kind: "approval"; readonly callId: string; readonly decision: ApprovalDecision };

export type NewHead = {
  readonly id: ThreadId;
  readonly title: string;
  readonly harness: HarnessId;
  readonly repo: Repo;
  readonly mode: ThreadMode;
  readonly model?: ModelRef;
  readonly thinkingLevel?: ThinkingLevel;
  /** Told to the agent in its system prompt, so the chat does not show it. */
  readonly startInstructions?: string | undefined;
};

/** A head that goes on with a session the harness saved itself, in the project folder. */
export type SavedHead = Pick<NewHead, "id" | "harness" | "repo"> & { readonly savedId: string };

/** `settings`: what the saved session runs with, for the head's record. */
export type ResumedHead = StartedHead & { readonly settings: RunSettings };

/** `message` is for the user. */
export type ResumeHeadFailure = {
  readonly kind: SessionFailure["kind"] | "unsupported" | "unknown_saved";
  readonly message: string;
};

export interface NodeSessions {
  /**
   * The node's session, ready for a delivery: attached when the thread has one, else started and
   * saved on the thread. One call at a time per node; a second caller gets the same answer.
   */
  ensureSession(threadId: ThreadId): Promise<Result<NodeSession, SessionFailure>>;
  /**
   * Attaches a session the harness still holds after a restart, so it is heard and can sleep. Does
   * not make the node's folder: a finished node's was removed, and nothing needs it until its next
   * message.
   */
  attachHeld(threadId: ThreadId): Promise<Result<void, SessionFailure>>;
  /**
   * `ensureSession` for work that starts a turn: the session also has the node's model and thinking
   * level, which can have changed on the node or on the head it inherits them from. What the harness
   * cannot change applies from the next session.
   */
  sessionForTurn(threadId: ThreadId): Promise<Result<NodeSession, SessionFailure>>;
  /**
   * Starts a new tree's head. Its records are written after the session exists, so a start that
   * fails leaves no tree, session or worktree behind.
   */
  startHead(head: NewHead): Promise<Result<StartedHead, SessionFailure>>;
  /**
   * Makes a saved session the head's. It stays asleep and starts no process: the first message
   * wakes it. The same saved session gives the same session id, so the caller looks for a thread
   * that has it before it saves another.
   */
  resumeHead(head: SavedHead): Promise<Result<ResumedHead, ResumeHeadFailure>>;
  /**
   * Removes the session and the worktree `startHead` made for a tree that was not saved. Never
   * throws: what stays behind is logged.
   */
  discardHead(head: StartedHead & { readonly repo: Repo }): Promise<void>;
  /**
   * A copy of the source node's session, up to and including `at`, with the prompt and the tools of
   * the node that gets it. Saves nothing: the caller puts the session on that node's thread.
   */
  forkSession(args: {
    readonly source: ThreadId;
    readonly node: NodeIdentity;
    readonly cwd: string;
    readonly at?: EntryKey;
  }): Promise<Result<NodeSession, ForkSessionFailure>>;
  /**
   * True when the harness says the node's session runs no turn and no background work. False when
   * it cannot be asked: Pi also answers "unknown session" when its host does not open, and the
   * node's subagents can still run then.
   */
  isQuiet(threadId: ThreadId): Promise<boolean>;
  /**
   * How long each shell command that the node left running has been running. Attaches the session,
   * so it can wake one that sleeps.
   */
  commandAges(threadId: ThreadId): Promise<readonly number[]>;
  /** Whether the harness has the node's session open, so a turn can run in it. Attaches nothing. */
  isHeld(threadId: ThreadId): Promise<boolean>;
  /**
   * Whether the node's session runs a turn. Attaches a session the harness holds, so the end of that
   * turn is heard. False when it cannot be asked: a delivery then says what is wrong.
   */
  isInTurn(threadId: ThreadId): Promise<boolean>;
  /** The nodes whose session this server attached or started, asleep or awake. */
  attached(): ThreadId[];
  /** Whether an attached node's session runs a turn, a compaction or background work. */
  isWorking(threadId: ThreadId): Promise<boolean>;
  /** Whether an attached node waits for a shell command it left running. Wakes no session. */
  awaitsCommand(threadId: ThreadId): Promise<boolean>;
  /** Frees the process of an attached node's session. False when it was in use. */
  sleep(threadId: ThreadId): Promise<boolean>;
  /** Whether the node's session sleeps or wakes up. Undefined when it is awake or not started. */
  sleepState(threadId: ThreadId): Promise<SessionSleepState | undefined>;
  /** Runs `work`, which needs the node's session. One that sleeps shows as waking until then. */
  whileWaking<T>(threadId: ThreadId, work: () => Promise<T>): Promise<T>;
  /** Gives the session the node has its settings now, not at its next turn. */
  applySettings(threadId: ThreadId): Promise<Result<void, SessionFailure>>;
  /**
   * Stops the node's running turn, and one that was cut off and is about to go on. Does nothing for
   * a node without a session.
   */
  stopRun(threadId: ThreadId): Promise<void>;
  /**
   * Hands the answer to the call the harness holds. False when nothing waits for it any more: the
   * turn was stopped or the harness restarted.
   */
  answerHeld(args: {
    readonly threadId: ThreadId;
    readonly sessionId: SessionId;
    readonly held: HeldAnswer;
  }): Promise<boolean>;
  /** Drops the event subscriptions. */
  stop(): void;
}

const sessionGone = (harness: HarnessId, sessionId: SessionId): SessionFailure => ({
  kind: "session_gone",
  message: `The ${harness} harness does not know session ${sessionId}.`,
});

/** A head runs the user's own extensions, so nothing they do can reach another session (SL-5). */
function processOf({ isHead }: Pick<NodeIdentity, "isHead">): SessionProcess {
  return isHead ? "own" : "shared";
}

/** `undefined`: not known, so never the same. */
function isSameModel(known: ModelRef | null | undefined, wanted: ModelRef | null): boolean {
  if (known === undefined || known === null || wanted === null) return known === wanted;
  return known.provider === wanted.provider && known.id === wanted.id;
}

function forkFailure(failure: ForkFailure): ForkSessionFailure {
  switch (failure.kind) {
    case "busy":
      return SESSION_BUSY;
    case "unknown_session":
      return { kind: "session_gone", message: "The harness does not know this node's session." };
    case "unknown_entry":
      return { kind: "unknown_entry", message: "The harness does not know this entry." };
    case "unavailable":
      return { kind: "harness_unavailable", message: `${failure.reason} ${failure.fixHint}` };
    default: {
      const _exhaustive: never = failure;
      return _exhaustive;
    }
  }
}

export function createNodeSessions({
  records,
  registry,
  worktrees,
  checksOf = () => undefined,
  folders,
  toolsFor,
  log,
  onEvent,
  aroundStop = (_threadId, abort) => abort(),
}: {
  records: ThreadRecords;
  registry: HarnessRegistry;
  worktrees: Pick<Worktrees, "ensure" | "recordOf" | "setupProblemAt">;
  /** The check commands of the project at `repoPath`. */
  checksOf?: ((repoPath: string) => CheckCommands | undefined) | undefined;
  folders: Pick<NodeFolders, "folderOf" | "recordedFolderOf">;
  toolsFor: (node: NodeIdentity, harness: Harness) => readonly CanopyTool[];
  log: Logger;
  /** Every event of a session this module started or attached. */
  onEvent?: (threadId: ThreadId, event: Parameters<HarnessEventListener>[0]) => void;
  /** Runs each `stopRun`; `abort` ends the turn the harness runs. */
  aroundStop?: (threadId: ThreadId, abort: () => Promise<void>) => Promise<void>;
}): NodeSessions {
  const pending = new Map<ThreadId, Promise<Result<NodeSession, SessionFailure>>>();
  const attachingHeld = new Map<ThreadId, Promise<Result<NodeSession, SessionFailure>>>();
  const watched = new Map<
    SessionId,
    { readonly threadId: ThreadId; readonly harness: Harness; readonly unsubscribe: Unsubscribe }
  >();
  /**
   * What each session runs with, as far as this process set it; null is the harness's default. An
   * absent field is unknown (attached after a restart, or a fork), so it is set again.
   */
  const applied = new Map<
    SessionId,
    { readonly model?: ModelRef | null; readonly level?: ThinkingLevel | null }
  >();

  /** Asleep when their message came, and not awake yet. */
  const waking = new Set<ThreadId>();

  function harnessOf(id: HarnessId): Result<Harness, SessionFailure> {
    const harness = registry.get(id);
    return harness.ok
      ? harness
      : err({
          kind: "harness_unavailable",
          message: `The ${id} harness is not registered on this server.`,
        });
  }

  /** True when nothing followed the session before. */
  function watch(threadId: ThreadId, { sessionId, harness }: NodeSession): boolean {
    if (onEvent === undefined || watched.has(sessionId)) return false;
    const subscribed = harness.subscribe({
      sessionId,
      listener: (event) => onEvent(threadId, event),
    });
    if (subscribed.ok) watched.set(sessionId, { threadId, harness, unsubscribe: subscribed.value });
    return subscribed.ok;
  }

  /** The node's own session, when it is attached. */
  function attachedSession(threadId: ThreadId): NodeSession | undefined {
    const sessionId = records.getThread(threadId)?.sessionId ?? null;
    const harness = sessionId === null ? undefined : watched.get(sessionId)?.harness;
    return sessionId === null || harness === undefined ? undefined : { sessionId, harness };
  }

  async function isHeld(threadId: ThreadId): Promise<boolean> {
    const thread = records.getThread(threadId);
    const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
    const sessionId = thread?.sessionId ?? null;
    if (tree === undefined || sessionId === null) return false;
    const harness = harnessOf(tree.harness);
    return harness.ok && (await harness.value.isHeld({ sessionId }));
  }

  async function sleepState(threadId: ThreadId): Promise<SessionSleepState | undefined> {
    if (waking.has(threadId)) return "waking";
    if ((records.getThread(threadId)?.sessionId ?? null) === null) return undefined;
    return (await isHeld(threadId)) ? undefined : "asleep";
  }

  /** Sets the model and thinking level the session does not have yet. */
  async function applyTo(
    { sessionId, harness }: NodeSession,
    settings: RunSettings,
  ): Promise<Result<void, SessionFailure>> {
    const { setModel, setThinking } = harness.capabilities;
    const model = settings.model ?? null;
    const level = settings.thinkingLevel ?? null;
    try {
      if (!isSameModel(applied.get(sessionId)?.model, model) && setModel.on) {
        const set = await setModel.setModel({ sessionId, model });
        if (!set.ok) return err(sessionGone(harness.id, sessionId));
        // The model can change the level, so the level is set again.
        applied.set(sessionId, { model });
      }
      if (level !== applied.get(sessionId)?.level && setThinking.on) {
        const set = await setThinking.setThinking({ sessionId, level });
        if (!set.ok) return err(sessionGone(harness.id, sessionId));
        applied.set(sessionId, { ...applied.get(sessionId), level });
      }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      return err({
        kind: "settings_refused",
        message: `The ${harness.id} harness refused this node's model or thinking level: ${reason}`,
      });
    }
    return ok(undefined);
  }

  /** Removes a session no thread has. */
  async function discardSession({ sessionId, harness }: NodeSession): Promise<void> {
    watched.get(sessionId)?.unsubscribe();
    watched.delete(sessionId);
    applied.delete(sessionId);
    try {
      // Unknown: already gone, which is what the caller wants.
      await harness.discard({ sessionId });
    } catch (error) {
      log.warn({ err: error, sessionId }, "discarding a session failed");
    }
  }

  async function removeHeadWorktree(args: { repoPath: string; path: string }): Promise<void> {
    const problem = await discardWorktree(args).catch((error: unknown) => String(error));
    if (problem === undefined) return;
    log.warn({ ...args, problem }, "removing the worktree of a head that did not start failed");
  }

  /** A head has its tree's id. A tree that is not saved yet has no build choice. */
  const guardOf = (
    node: Pick<Parameters<typeof guardFor>[0], "threadId" | "isHead" | "folder" | "repo"> & {
      /** For a child that is not saved yet. */
      readonly treeId?: TreeId;
    },
  ): SessionGuard =>
    guardFor({
      ...node,
      treeId: node.isHead
        ? node.threadId
        : (node.treeId ?? records.getThread(node.threadId)?.treeId ?? node.threadId),
      worktrees,
      buildChoice: node.isHead ? (records.getTree(node.threadId)?.buildChoice ?? null) : null,
    });

  /**
   * Makes the folders for temporary and shared files of a node that writes. The node can have
   * deleted them, and a session from before they existed has none. A node works without them, so a
   * failure is only logged.
   */
  async function makeWorkFolders(thread: ThreadRecord): Promise<void> {
    const tree = records.getTree(thread.treeId);
    if (tree === undefined) return;
    const { id: threadId } = thread;
    const folder = await folders.folderOf(thread, tree.repo);
    if (!folder.ok) return;
    const isHead = thread.parentId === null;
    const guard = guardOf({ threadId, isHead, folder: folder.value, repo: tree.repo });
    if (!guard.writes) return;
    for (const [area, place] of [
      ["tmp", guard.scratch],
      ["shared", guard.shared],
    ] as const) {
      if (place === undefined) continue;
      const made = await ensureWorkFolder({ ...place, area }, { create: true });
      if (made.kind === "failed") {
        log.warn({ threadId, area, problem: made.message }, "a node has no folder for its files");
      }
    }
  }

  const notesOn = ({ cwd, repo }: { cwd: string; repo: Repo }): string[] =>
    folderNotes({ checks: checksOf(repo.path), setupProblem: worktrees.setupProblemAt(cwd) });

  const promptFor = async ({
    who,
    guard,
    settings: { extraInstructions, startAs },
    cwd,
    repo,
    startInstructions,
  }: {
    readonly who: NodeIdentity;
    readonly guard: SessionGuard;
    readonly settings: RunSettings;
    readonly cwd: string;
    readonly repo: Repo;
    readonly startInstructions: string | undefined;
  }): Promise<string> =>
    [
      systemPromptFor({
        ...who,
        extraInstructions,
        folders: await usableFolders(guard),
      }),
      ...startAsTexts({ startAs, cwd, repoPath: repo.path }),
      ...notesOn({ cwd, repo }),
      ...(startInstructions === undefined ? [] : [startInstructions]),
    ].join("\n\n");

  async function start(
    node: NodeIdentity & {
      readonly harness: Harness;
      readonly cwd: string;
      readonly repo: Repo;
      readonly settings: RunSettings;
      readonly startInstructions?: string | undefined;
    },
  ): Promise<Result<NodeSession, SessionFailure>> {
    const { harness, cwd, repo, settings, startInstructions, ...who } = node;
    const { model } = settings;
    const guard = guardOf({ ...who, folder: cwd, repo });
    const started = await harness.start({
      cwd,
      systemPrompt: await promptFor({ who, guard, settings, cwd, repo, startInstructions }),
      tools: toolsFor(who, harness),
      guard,
      process: processOf(who),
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
    // The port's `start` takes a model only; the level is the harness's default for it.
    applied.set(session.sessionId, { model: model ?? null, level: null });
    const set = await applyTo(session, settings);
    if (set.ok) return ok(session);
    await discardSession(session);
    return set;
  }

  /** What the node runs with: an unset field inherits the head's (`run-settings.ts`). */
  const settingsOf = (thread: ThreadRecord): RunSettings => ({
    ...records.getThread(thread.treeId)?.runSettings,
    ...thread.runSettings,
  });

  /** What the thread's every session is told about the new task its tree started on (F148). */
  const startInstructionsOf = (threadId: ThreadId): string | undefined => {
    const kind = records.getThread(threadId)?.newTaskKind ?? null;
    return kind === null ? undefined : taskStartInstructions(kind);
  };

  async function ensure(
    threadId: ThreadId,
    { makesFolder }: { readonly makesFolder: boolean },
  ): Promise<Result<NodeSession, SessionFailure>> {
    const thread = records.getThread(threadId);
    const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
    if (thread === undefined || tree === undefined) {
      return err({ kind: "no_thread", message: `No thread ${threadId}.` });
    }
    const harness = harnessOf(tree.harness);
    if (!harness.ok) return harness;
    const cwd = makesFolder
      ? await folders.folderOf(thread, tree.repo)
      : ok(folders.recordedFolderOf(thread, tree.repo));
    if (!cwd.ok) return err({ kind: "worktree_failed", message: cwd.error });
    const who = { threadId, role: thread.role, isHead: thread.parentId === null };

    if (thread.sessionId !== null) {
      const { sessionId } = thread;
      const attached = await harness.value.attach({
        sessionId,
        tools: toolsFor(who, harness.value),
        guard: guardOf({ ...who, folder: cwd.value, repo: tree.repo }),
        process: processOf(who),
      });
      if (!attached.ok) {
        return err(sessionGone(tree.harness, sessionId));
      }
      const session = { sessionId, harness: harness.value };
      // An open chat shows the saved rows until the session is attached; now it can follow it.
      if (watch(threadId, session)) records.touch(threadId);
      return ok(session);
    }

    const session = await start({
      ...who,
      harness: harness.value,
      cwd: cwd.value,
      repo: tree.repo,
      settings: settingsOf(thread),
      startInstructions: startInstructionsOf(threadId),
    });
    if (session.ok) {
      records.updateThread({ id: threadId, patch: { sessionId: session.value.sessionId } });
    }
    return session;
  }

  function ensureSession(threadId: ThreadId): Promise<Result<NodeSession, SessionFailure>> {
    const running = pending.get(threadId);
    if (running !== undefined) return running;
    // One attach at a time; the one that waits then makes the folder.
    const attaching = attachingHeld.get(threadId) ?? Promise.resolve();
    const next = attaching
      .then(() => ensure(threadId, { makesFolder: true }))
      .finally(() => pending.delete(threadId));
    pending.set(threadId, next);
    return next;
  }

  async function attachHeld(threadId: ThreadId): Promise<Result<void, SessionFailure>> {
    const running = pending.get(threadId) ?? attachingHeld.get(threadId);
    if (running !== undefined) {
      const session = await running;
      return session.ok ? ok(undefined) : session;
    }
    if (!(await isHeld(threadId)) || pending.has(threadId)) return ok(undefined);
    const next = ensure(threadId, { makesFolder: false }).finally(() =>
      attachingHeld.delete(threadId),
    );
    attachingHeld.set(threadId, next);
    const session = await next;
    return session.ok ? ok(undefined) : session;
  }

  async function sessionForTurn(threadId: ThreadId): Promise<Result<NodeSession, SessionFailure>> {
    const session = await ensureSession(threadId);
    if (!session.ok) return session;
    // Read now: the settings can change while the session opens.
    const thread = records.getThread(threadId);
    if (thread === undefined) return session;
    await makeWorkFolders(thread);
    const set = await applyTo(session.value, settingsOf(thread));
    return set.ok ? session : set;
  }

  return {
    ensureSession,
    attachHeld,
    sessionForTurn,

    async forkSession({ source, node, cwd, at }) {
      // A harness only forks a session it knows.
      const session = await ensureSession(source);
      if (!session.ok) return session;
      const { harness, sessionId } = session.value;
      const { fork } = harness.capabilities;
      if (!fork.on) return err({ kind: "unsupported", message: fork.reason });
      // The copy runs with the source's settings: a fork's thread gets them too.
      const thread = records.getThread(source);
      const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
      if (thread === undefined || tree === undefined) {
        return err({ kind: "no_thread", message: `No thread ${source}.` });
      }
      const guard = guardOf({ ...node, treeId: tree.id, folder: cwd, repo: tree.repo });
      const forked = await fork.fork({
        sessionId,
        cwd,
        systemPrompt: await promptFor({
          who: node,
          guard,
          settings: settingsOf(thread),
          cwd,
          repo: tree.repo,
          // Of the thread the copy is for: another thread's fork did not start on the task.
          startInstructions: startInstructionsOf(node.threadId),
        }),
        tools: toolsFor(node, harness),
        guard,
        process: processOf(node),
        ...(at === undefined ? {} : { at }),
      });
      if (!forked.ok) return err(forkFailure(forked.error));
      const copy = { sessionId: forked.value, harness };
      watch(node.threadId, copy);
      return ok(copy);
    },

    async isQuiet(threadId) {
      // Attached again so its events arrive when it is still busy.
      const session = await ensureSession(threadId);
      if (!session.ok) return false;
      const { sessionId, harness } = session.value;
      const activity = await harness.activity({ sessionId });
      return activity.ok && activity.value.kind === "idle";
    },

    async commandAges(threadId) {
      const session = await ensureSession(threadId);
      if (!session.ok) return [];
      const { sessionId, harness } = session.value;
      return harness.commandAges({ sessionId });
    },

    isHeld,

    async isInTurn(threadId) {
      // No turn runs in one that is not held, and attaching it could wake it.
      if (!(await isHeld(threadId))) return false;
      const session = await ensureSession(threadId);
      if (!session.ok) return false;
      const { sessionId, harness } = session.value;
      const activity = await harness.activity({ sessionId });
      return activity.ok && activity.value.kind === "running";
    },

    sleepState,

    async whileWaking(threadId, work) {
      if ((await sleepState(threadId)) !== "asleep") return work();
      waking.add(threadId);
      records.touch(threadId);
      try {
        return await work();
      } finally {
        waking.delete(threadId);
        records.touch(threadId);
      }
    },

    attached: () =>
      [...watched].flatMap(([sessionId, { threadId }]) =>
        records.getThread(threadId)?.sessionId === sessionId ? [threadId] : [],
      ),

    async isWorking(threadId) {
      const session = attachedSession(threadId);
      if (session === undefined) return false;
      const activity = await session.harness.activity({ sessionId: session.sessionId });
      return activity.ok && activity.value.kind !== "idle";
    },

    async awaitsCommand(threadId) {
      const session = attachedSession(threadId);
      if (session === undefined) return false;
      const { harness, sessionId } = session;
      return commandWaitMs(await harness.commandAges({ sessionId })) > 0;
    },

    async sleep(threadId) {
      const session = attachedSession(threadId);
      if (session === undefined) return true;
      const slept = await session.harness.sleep({ sessionId: session.sessionId });
      if (slept.ok) records.touch(threadId);
      return slept.ok;
    },

    async applySettings(threadId) {
      if ((records.getThread(threadId)?.sessionId ?? null) === null) return ok(undefined);
      const session = await sessionForTurn(threadId);
      return session.ok ? ok(undefined) : session;
    },

    async startHead({
      id,
      title,
      harness: harnessId,
      repo,
      mode,
      model,
      thinkingLevel,
      startInstructions,
    }) {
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
      let started: StartedHead | undefined;
      try {
        const session = await start({
          threadId: id,
          role: "lead",
          isHead: true,
          harness: harness.value,
          cwd: worktreePath ?? repo.path,
          repo,
          startInstructions,
          settings: {
            ...(model === undefined ? {} : { model }),
            ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
          },
        });
        if (!session.ok) return session;
        started = { ...session.value, worktreePath };
        return ok(started);
      } finally {
        if (started === undefined && worktreePath !== null) {
          await removeHeadWorktree({ repoPath: repo.path, path: worktreePath });
        }
      }
    },

    async resumeHead({ id, harness: harnessId, repo, savedId }) {
      const harness = harnessOf(harnessId);
      if (!harness.ok) return harness;
      const { terminal } = harness.value.capabilities;
      if (!terminal.on) return err({ kind: "unsupported", message: terminal.reason });
      const who: NodeIdentity = { threadId: id, role: "lead", isHead: true };
      const cwd = repo.path;
      const resumed = await terminal.resume({
        savedId,
        cwd,
        systemPrompt: [systemPromptFor(who), ...notesOn({ cwd, repo })].join("\n\n"),
        tools: toolsFor(who, harness.value),
        guard: guardOf({ ...who, folder: cwd, repo }),
        process: processOf(who),
      });
      if (!resumed.ok) {
        return err({
          kind: resumed.error.kind,
          message: `The ${harnessId} harness has no saved session ${savedId} for ${cwd}.`,
        });
      }
      const { sessionId, model, thinkingLevel } = resumed.value;
      return ok({
        sessionId,
        harness: harness.value,
        worktreePath: null,
        settings: {
          ...(model === undefined ? {} : { model }),
          ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
        },
      });
    },

    async discardHead({ repo, worktreePath, ...session }) {
      // The session goes first: it runs in the worktree.
      await discardSession(session);
      if (worktreePath !== null) {
        await removeHeadWorktree({ repoPath: repo.path, path: worktreePath });
      }
    },

    async stopRun(threadId) {
      const thread = records.getThread(threadId);
      const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
      if (tree === undefined || thread === undefined || thread.sessionId === null) return;
      const { sessionId } = thread;
      const harness = harnessOf(tree.harness);
      await aroundStop(threadId, async () => {
        // A session the harness does not know runs nothing.
        if (harness.ok) await harness.value.abort({ sessionId });
      });
    },

    async answerHeld({ threadId, sessionId, held }) {
      const thread = records.getThread(threadId);
      const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
      const harness = tree === undefined ? undefined : harnessOf(tree.harness);
      if (harness === undefined || !harness.ok) return false;
      const { nativeAsks, toolApprovals } = harness.value.capabilities;
      if (held.kind === "ask") {
        const { askId, answer } = held;
        return nativeAsks.on && (await nativeAsks.answerAsk({ sessionId, askId, answer })).ok;
      }
      const { callId, decision } = held;
      return (
        toolApprovals.on &&
        (await toolApprovals.resolveApproval({ sessionId, callId, decision })).ok
      );
    },

    stop() {
      for (const { unsubscribe } of watched.values()) unsubscribe();
      watched.clear();
    },
  };
}
