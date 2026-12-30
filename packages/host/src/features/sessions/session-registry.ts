/**
 * The sessions one host runs, keyed by the server's session key. Owns the write lock on each
 * session file (one writer per file, option1-rewrite.md "Durability"), numbers events, keeps the
 * replay buffer and reports status.
 */
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ImageContent } from "@earendil-works/pi-ai";
import type {
  InlineExtension,
  ModelRuntime,
  SessionManager,
} from "@earendil-works/pi-coding-agent";
import { INVALID_PARAMS, ProtocolError } from "@/features/protocol/connection";
import {
  HOST_ERROR,
  type HostClass,
  type HostToServer,
  type NodePolicy,
  type ParamsOut,
  type PiChild,
  type PiEvent,
  type ResultIn,
  type ResultOut,
  type ServerToHost,
  type SessionEvent,
  type SessionHolder,
  type SessionStatus,
} from "@/features/protocol/messages";
import type { Sdk } from "@/features/sdk/load-sdk";
import { ForkSourceError, writeSessionFork } from "./fork";
import { EntryTail } from "./entry-tail";
import { repairDanglingToolCalls } from "./repair";
import {
  type DenyEntry,
  NODE_DENY_LIST,
  TERMINAL_DENY_LIST,
} from "@/features/protocol/deny-defaults";
import { EventStream } from "./event-stream";
import { DIALOG_HOLD_MS, HostDialogs, type SendDialog } from "./dialogs/host-dialogs";
import { createUiContext } from "./dialogs/ui-context";
import { extensionSupport } from "./extension-support";
import * as controls from "./session-controls";
import {
  createPiSession,
  disposePiSession,
  LoadQueue,
  type OpenedSession,
} from "./opening/open-session";
import { capContextWindows } from "./opening/context-cap";
import { listFolderModels } from "./opening/folder-models";
import { listSessions, type SessionListDeps, terminalPiFor } from "./listing/session-list";
import { RequestMarkers } from "./requests";
import { ChildTracker } from "./child-tracker";
import { isLockedError, lockSession } from "./session-lock";
import { SessionScope } from "./session-scope";
import { canopyNodeExtension } from "@/features/canopy-node/canopy-node-extension";
import { piCheckPath } from "@/features/machine-load/clashing-commands";
import { MachineSlots } from "@/features/machine-load/machine-slots";
import { createProxyTools, type ProxyRetry } from "@/features/canopy-node/proxy-tools";

/** Sends a `canopy.tool` request to the server; `undefined` when none is connected. */
export type SendCanopyTool = (
  params: ParamsOut<typeof HostToServer, "canopy.tool">,
  signal: AbortSignal,
) => Promise<ResultOut<typeof HostToServer, "canopy.tool">> | undefined;
/**
 * Sends a `canopy.hook` request to the server; `undefined` when none is connected. A registry
 * without it answers every hook with nothing, so a guarded call is refused.
 */
export type SendCanopyHook = (
  params: ParamsOut<typeof HostToServer, "canopy.hook">,
  signal: AbortSignal,
) => Promise<ResultOut<typeof HostToServer, "canopy.hook">> | undefined;

/**
 * After a session's last pi child exits, how long it stays `waiting` for the followUp turn the
 * child's extension starts with the result (SP16 saw it 2 ms later).
 */
export const CHILD_GRACE_MS = 250;

/**
 * Most methods ignore `requestId`. The ones that send a message into the session, and `compact`,
 * take it as optional ({@link OnceParams}) and skip a repeat (`requests.ts`); tests may leave it out.
 */
type Params<M extends keyof typeof ServerToHost> = Omit<
  ParamsOut<typeof ServerToHost, M>,
  "requestId"
>;
type OnceParams<
  M extends "session.prompt" | "session.steer" | "session.followUp" | "session.compact",
> = Params<M> & { requestId?: string };
type Result<M extends keyof typeof ServerToHost> = ResultIn<typeof ServerToHost, M>;

export interface StatusUpdate {
  sessionKey: string;
  status: SessionStatus;
  detail?: string;
}

export interface ChildrenUpdate {
  sessionKey: string;
  children: PiChild[];
}

export interface CommandsUpdate {
  sessionKey: string;
  commands: { ageMs: number }[];
}

export interface SessionRegistryOptions {
  sdk: Sdk;
  agentDir: string;
  hostClass: HostClass;
  modelRuntime: ModelRuntime;
  /** Inline extensions every session loads (tests: the scripted provider). */
  extensionFactories?: readonly InlineExtension[];
  settingsOverrides?: Record<string, unknown>;
  denyLists?: { node: readonly DenyEntry[]; terminal: readonly DenyEntry[] };
  replayCapacity?: number;
  onEvent: (event: SessionEvent) => void;
  onStatus: (update: StatusUpdate) => void;
  /** A session's live pi children changed (`session.children`). */
  onChildren?: (update: ChildrenUpdate) => void;
  /** A `bash` command of a session started or ended (`session.runningCommands`). */
  onCommands?: (update: CommandsUpdate) => void;
  /** Fire-and-forget extension UI (`session.ui`). */
  onUi?: (update: UiUpdate) => void;
  /** Sends an extension dialog to the server. Without it, every dialog is refused. */
  sendDialog?: SendDialog;
  /** Node sessions' canopy tools; without it, every call waits for a server, then fails soft. */
  sendTool?: SendCanopyTool;
  /** Node sessions' `canopy.hook`; without it, hooks change nothing. */
  sendHook?: SendCanopyHook;
  /** How long canopy tools retry while no server answers (tests shorten it). */
  proxyRetry?: ProxyRetry;
  /** The `pi` processes running now (`terminal-pis.ts`); tests pass a fixed list. */
  terminalPis?: SessionListDeps["terminalPis"];
  /** Whether a canopy host holds a file's lock; tests pass a stub. */
  lockedByCanopy?: SessionListDeps["lockedByCanopy"];
}

export interface UiUpdate {
  sessionKey: string;
  method: string;
  args: unknown[];
}

interface LiveSession {
  key: string;
  role: "terminal" | "node";
  file: string;
  opened: OpenedSession;
  stream: EventStream;
  tail: EntryTail;
  status: SessionStatus;
  /** Between `agent_start` and `agent_settled`. */
  running: boolean;
  /** Between `compaction_start` and `compaction_end`; pi refuses prompts during a manual one. */
  compacting: boolean;
  /** Set while the session waits {@link CHILD_GRACE_MS} after its last pi child exited. */
  childGrace: ReturnType<typeof setTimeout> | undefined;
  /** The commands of its `bash` calls that run now, by call id. */
  readonly shellCalls: Map<string, string>;
  /** `requestId`s pi already accepted (`canopy.request` entries). */
  markers: RequestMarkers;
  /** Sends still waiting on pi, so a concurrent resend waits for the first instead of doubling. */
  inFlight: Map<string, Promise<void>>;
  /** A node's guard policy; `canopy-node` reads it on every tool call. */
  policy: { current: NodePolicy | undefined };
  unsubscribe: () => void;
  release: () => Promise<void>;
}

export class SessionRegistry {
  private readonly sessions = new Map<string, LiveSession>();
  /** Keys being opened, so a second open of the same key fails before it loads anything. */
  private readonly opening = new Set<string>();
  /** Last seq per key for the host's life, so a reopened session keeps counting up. */
  private readonly lastSeqs = new Map<string, number>();
  private readonly loads = new LoadQueue();
  private readonly dialogs: HostDialogs;
  /** Every call into a session runs inside it, so the session's child processes are known. */
  private readonly scope = new SessionScope();
  private readonly children: ChildTracker;

  /** Shared with every host that uses the same agent folder. */
  private readonly slots: MachineSlots;

  private readonly options: SessionRegistryOptions;

  constructor(options: SessionRegistryOptions) {
    // Here, so every session and every model change goes through the cap.
    this.options = { ...options, modelRuntime: capContextWindows(options.modelRuntime) };
    this.slots = new MachineSlots({ dir: join(options.agentDir, "state", "canopy-slots") });
    this.dialogs = new HostDialogs(options.sendDialog ?? (() => undefined), (key) =>
      this.refreshStatus(key),
    );
    this.children = new ChildTracker(
      this.scope,
      (key) => this.childrenChanged(key),
      (key) => this.sessions.get(key)?.shellCalls.values() ?? [],
      (key) => this.commandsChanged(key),
    );
  }

  /** Stops watching child processes. Call after {@link closeAll} when the host stops. */
  dispose(): void {
    this.children.dispose();
  }

  /** Live pi children the session started (`plan_multi`, `review_multi`, a headless subagent). */
  childCount(sessionKey: string): number {
    return this.children.count(sessionKey);
  }

  /** The server's `dialog.answer`: false when no dialog with that id still waits. */
  answerDialog(dialogId: string, answer: unknown): boolean {
    return this.dialogs.answer(dialogId, answer);
  }

  /** Open sessions plus those still opening. */
  get size(): number {
    return this.sessions.size + this.opening.size;
  }

  /**
   * Whether a session opens, runs a turn, compacts, takes a message, waits on a dialog or a
   * child's result, or has a live child process. A host stays up while this holds.
   */
  get busy(): boolean {
    if (this.opening.size > 0) return true;
    return [...this.sessions.values()].some(
      (live) =>
        live.running ||
        live.compacting ||
        live.inFlight.size > 0 ||
        live.childGrace !== undefined ||
        this.dialogs.countFor(live.key) > 0 ||
        this.children.hasProcess(live.key),
    );
  }

  summaries(): Result<"host.hello">["sessions"] {
    return [...this.sessions.values()].map((live) => ({
      sessionKey: live.key,
      file: live.file,
      status: live.status,
      lastSeq: live.stream.lastSeq,
    }));
  }

  async open(params: Params<"session.open">): Promise<Result<"session.open">> {
    const { sessionKey } = params;
    if (this.sessions.has(sessionKey) || this.opening.has(sessionKey)) {
      throw new ProtocolError(HOST_ERROR.alreadyOpen, `alreadyOpen: ${sessionKey}`);
    }
    if (params.readOnly) {
      throw new ProtocolError(
        HOST_ERROR.unsupported,
        "unsupported: read-only opens (the server reads idle session files itself)",
      );
    }
    if (params.role !== "node" && (params.canopyTools.length > 0 || params.policy)) {
      throw new ProtocolError(INVALID_PARAMS, "canopy tools and policies are for node sessions");
    }
    this.opening.add(sessionKey);
    try {
      return await this.scope.run(sessionKey, () => this.openLocked(params));
    } finally {
      this.opening.delete(sessionKey);
    }
  }

  private async openLocked(params: Params<"session.open">): Promise<Result<"session.open">> {
    const { sdk } = this.options;
    const { sessionKey, cwd } = params;
    if (params.file !== undefined && params.forkFrom !== undefined) {
      throw new ProtocolError(INVALID_PARAMS, "session.open takes file or forkFrom, not both");
    }
    if (params.file !== undefined && params.checkTerminalPi) {
      const pid = await terminalPiFor(this.options, params.file, cwd);
      if (pid !== undefined) {
        const holder: SessionHolder = { by: "pi", pid };
        throw new ProtocolError(HOST_ERROR.locked, `locked: ${params.file} (pi ${pid})`, {
          holder,
        });
      }
    }
    const { sessionManager, existing } = await sessionManagerFor(sdk, params);
    const loaded = sessionManager.getEntries().length;
    const file = sessionManager.getSessionFile();
    if (!file) throw new Error(`session manager for ${sessionKey} has no file`);
    // pi writes a new session's file (and its folder) only after the first reply; the lock needs
    // the folder now.
    await mkdir(dirname(file), { recursive: true });

    const release = await this.takeLock(sessionKey, file);
    // Under the lock no other host writes the file: close the calls a killed host left open. The
    // results come after `loaded`, so the tail streams them as events.
    // A fork cut from a turn in flight can end with open calls too.
    if (existing) repairDanglingToolCalls(sessionManager);
    const policy = { current: params.policy };
    const node = params.role === "node" ? this.nodeWiring(sessionKey, cwd, params, policy) : {};
    let opened: OpenedSession;
    try {
      opened = await createPiSession(
        {
          ...this.options,
          extensionFactories: this.options.extensionFactories ?? [],
          loads: this.loads,
        },
        {
          cwd,
          sessionManager,
          deny: params.deny ?? this.denyList(params.role),
          ...(params.skills ? { skills: params.skills } : {}),
          ...(params.model ? { model: params.model } : {}),
          ...(params.thinking ? { thinking: params.thinking } : {}),
          ...(params.activeTools
            ? { activeTools: withCanopyTools(params.activeTools, params.canopyTools) }
            : {}),
          ...node,
          uiContext: createUiContext({
            sdk,
            sessionKey,
            dialogs: this.dialogs,
            holdMs: DIALOG_HOLD_MS[params.role],
            notify: (method, args) => this.options.onUi?.({ sessionKey, method, args }),
          }),
        },
      );
    } catch (error) {
      this.dialogs.cancelSession(sessionKey);
      await release();
      throw error;
    }

    const stream = new EventStream(sessionKey, {
      ...(this.options.replayCapacity ? { capacity: this.options.replayCapacity } : {}),
      lastSeq: this.lastSeqs.get(sessionKey) ?? 0,
    });
    const send = (event: PiEvent): void => {
      const numbered = stream.push(event);
      this.lastSeqs.set(sessionKey, numbered.seq);
      this.options.onEvent(numbered);
    };
    const live: LiveSession = {
      key: sessionKey,
      role: params.role,
      file,
      opened,
      stream,
      tail: new EntryTail(() => sessionManager.getEntries(), loaded, send),
      status: "idle",
      running: false,
      compacting: false,
      childGrace: undefined,
      shellCalls: new Map(),
      markers: new RequestMarkers(sessionManager),
      inFlight: new Map(),
      policy,
      unsubscribe: () => {},
      release,
    };
    live.unsubscribe = opened.session.subscribe((event) => {
      // A command that already ended must not show as the one the finished turn waits for.
      if (event.type === "agent_settled") this.children.dropEnded();
      send({ ...event });
      live.tail.after(event.type);
      if (event.type === "agent_start") {
        live.running = true;
        clearTimeout(live.childGrace);
        live.childGrace = undefined;
        this.refreshStatus(sessionKey);
      } else if (event.type === "agent_settled") {
        live.running = false;
        this.refreshStatus(sessionKey);
      } else if (event.type === "tool_execution_start") {
        const command: unknown = event.toolName === "bash" ? event.args?.command : undefined;
        if (typeof command === "string") live.shellCalls.set(event.toolCallId, command);
      } else if (event.type === "tool_execution_end") {
        live.shellCalls.delete(event.toolCallId);
      } else if (event.type === "compaction_start") {
        live.compacting = true;
      } else if (event.type === "compaction_end") {
        live.compacting = false;
      }
    });
    this.sessions.set(sessionKey, live);
    live.tail.flush();
    this.options.onStatus({ sessionKey, status: "idle" });
    // One it left running when it was last closed here.
    if (this.commandList(sessionKey).length > 0) this.commandsChanged(sessionKey);
    return {
      file,
      piSessionId: opened.session.sessionId,
      lastSeq: stream.lastSeq,
      current: controls.currentSettings(opened.session),
      warnings: [
        ...opened.warnings,
        ...opened.denied.map((entry) => `denied ${entry.name}: ${entry.reason}`),
      ],
    };
  }

  /**
   * Accepted once pi has started or queued the prompt; the run itself streams as events. A
   * `requestId` pi already accepted is answered `ok` without sending again (`requests.ts`).
   */
  prompt(params: OnceParams<"session.prompt">): Promise<Result<"session.prompt">> {
    return this.scope.run(params.sessionKey, () => this.promptIn(params));
  }

  private async promptIn(params: OnceParams<"session.prompt">): Promise<Result<"session.prompt">> {
    const live = this.require(params.sessionKey);
    let isHandled = false;
    await this.once(live, params.requestId, async () => {
      await new Promise<void>((resolve, reject) => {
        let accepted = false;
        live.opened.session
          .prompt(params.text, {
            images: toImages(params.images),
            source: "rpc",
            ...(params.whenBusy === undefined ? {} : { streamingBehavior: params.whenBusy }),
            preflightResult: (disposition) => {
              accepted = true;
              isHandled = disposition === "handled";
              resolve();
            },
          })
          .catch((error: unknown) => {
            if (!accepted) reject(error);
            else this.setStatus(live, "error", errorText(error));
          });
      });
    });
    return isHandled ? { ok: true, handled: true } : { ok: true };
  }

  async steer(params: OnceParams<"session.steer">): Promise<Result<"session.steer">> {
    const live = this.require(params.sessionKey);
    return await this.scope.run(live.key, async () => {
      await this.once(live, params.requestId, async () => {
        await live.opened.session.steer(params.text, toImages(params.images), { source: "rpc" });
      });
      return { ok: true };
    });
  }

  async followUp(params: OnceParams<"session.followUp">): Promise<Result<"session.followUp">> {
    const live = this.require(params.sessionKey);
    return await this.scope.run(live.key, async () => {
      await this.once(live, params.requestId, async () => {
        await live.opened.session.followUp(params.text, toImages(params.images), {
          source: "rpc",
        });
      });
      return { ok: true };
    });
  }

  /** `canopy-node` and the proxy tools for a node session. */
  private nodeWiring(
    sessionKey: string,
    cwd: string,
    params: Params<"session.open">,
    policy: LiveSession["policy"],
  ) {
    const { sendTool, sendHook, proxyRetry } = this.options;
    return {
      extensions: [
        canopyNodeExtension({
          cwd,
          machine: {
            slots: this.slots,
            piCheck: piCheckPath(this.options.agentDir),
            sessionKey,
          },
          policy: () => policy.current,
          sendHook: (call, signal) =>
            sendHook === undefined
              ? Promise.resolve({ messages: [] })
              : sendHook({ sessionKey, ...call }, signal),
        }),
      ],
      customTools: createProxyTools(
        params.canopyTools,
        (call, signal) => sendTool?.({ sessionKey, ...call }, signal),
        proxyRetry,
      ),
    };
  }

  setPolicy(params: Params<"session.setPolicy">): Result<"session.setPolicy"> {
    const live = this.require(params.sessionKey);
    if (live.role !== "node") {
      throw new ProtocolError(INVALID_PARAMS, `${params.sessionKey} is not a node session`);
    }
    live.policy.current = params.policy;
    return { ok: true };
  }

  /** Whether pi accepted a message with this id (it may still wait in pi's queue) or compacted. */
  hasRequest(
    params: ParamsOut<typeof ServerToHost, "session.hasRequest">,
  ): Result<"session.hasRequest"> {
    return { found: this.require(params.sessionKey).markers.has(params.requestId) };
  }

  /** Runs `send` unless `requestId` was done before, then marks it done. */
  private async once(
    live: LiveSession,
    requestId: string | undefined,
    send: () => Promise<void>,
  ): Promise<void> {
    if (requestId === undefined) return send();
    if (live.markers.has(requestId)) return;
    const pending = live.inFlight.get(requestId);
    if (pending !== undefined) return pending;
    const sending = send().then(() => live.markers.mark(requestId));
    live.inFlight.set(requestId, sending);
    try {
      await sending;
    } finally {
      live.inFlight.delete(requestId);
    }
  }

  async abort(params: Params<"session.abort">): Promise<Result<"session.abort">> {
    const live = this.require(params.sessionKey);
    return await this.scope.run(live.key, async () => {
      await this.dialogs.refuseDuring(live.key, () => live.opened.session.abort());
      return { ok: true };
    });
  }

  /**
   * Resolves once the compaction finished; its entry arrives as a `canopy_entries` event. A
   * `requestId` that compacted before is answered `ok` without compacting again.
   */
  async compact(params: OnceParams<"session.compact">): Promise<Result<"session.compact">> {
    const live = this.require(params.sessionKey);
    return await this.scope.run(live.key, async () => {
      await this.once(live, params.requestId, async () => {
        await live.opened.session.compact(params.instructions);
      });
      live.tail.flush();
      return { ok: true };
    });
  }

  commands(params: Params<"session.commands">): Result<"session.commands"> {
    const live = this.require(params.sessionKey);
    return this.scope.run(live.key, () => ({
      commands: controls.listCommands(live.opened.session),
    }));
  }

  /** History: the sessions saved for a cwd in pi's folder, each with who else writes it. */
  async listSessions(params: Params<"sessions.list">): Promise<Result<"sessions.list">> {
    return { sessions: await listSessions(this.options, params.cwd, params.sessionDir) };
  }

  models(params: Params<"models.list">): Promise<Result<"models.list">> {
    return controls.listModels(this.require(params.sessionKey).opened.session);
  }

  /** What the open sessions' extensions can do here; loads nothing. */
  extensionSupport(): Result<"extensions.support"> {
    return {
      extensions: [...this.sessions.values()].flatMap(({ opened }) =>
        extensionSupport(opened.session.resourceLoader.getExtensions(), opened.loadedAt),
      ),
    };
  }

  /** The models a new session in a folder could use; opens no session here. */
  modelsForFolder(params: Params<"models.forFolder">): Promise<Result<"models.forFolder">> {
    return listFolderModels(
      {
        ...this.options,
        extensionFactories: this.options.extensionFactories ?? [],
        loads: this.loads,
      },
      { cwd: params.cwd, deny: params.deny ?? this.denyList("node") },
    );
  }

  async setModel(params: Params<"session.setModel">): Promise<Result<"session.setModel">> {
    const live = this.require(params.sessionKey);
    return await this.scope.run(live.key, () =>
      controls.setModel(live.opened.session, params.model, this.options),
    );
  }

  async setThinking(params: Params<"session.setThinking">): Promise<Result<"session.setThinking">> {
    const live = this.require(params.sessionKey);
    return await this.scope.run(live.key, () =>
      controls.setThinking(live.opened.session, params.level, this.options),
    );
  }

  replay(params: Params<"session.replay">): Result<"session.replay"> {
    const live = this.require(params.sessionKey);
    return {
      ...live.stream.replay(params.sinceSeq),
      status: live.status,
      compacting: live.compacting,
      children: this.childList(live.key),
      commands: this.commandList(live.key),
      announcesCommands: true,
      dialogs: this.dialogs.openFor(live.key),
    };
  }

  async endCommands({
    sessionKey,
  }: Params<"session.endCommands">): Promise<Result<"session.endCommands">> {
    await this.children.endCommands(this.require(sessionKey).key);
    return { ok: true };
  }

  async close(params: Params<"session.close">): Promise<Result<"session.close">> {
    const live = this.require(params.sessionKey);
    await this.closeLive(live);
    return { ok: true };
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.sessions.values()].map((live) => this.closeLive(live)));
  }

  private async closeLive(live: LiveSession): Promise<void> {
    this.sessions.delete(live.key);
    clearTimeout(live.childGrace);
    live.childGrace = undefined;
    // An extension awaiting a dialog would hold up the shutdown.
    this.dialogs.cancelSession(live.key);
    live.tail.flush();
    try {
      await disposePiSession(live.opened.session);
    } finally {
      live.unsubscribe();
      await live.release();
      this.setStatus(live, "closed");
    }
  }

  private async takeLock(sessionKey: string, file: string): Promise<() => Promise<void>> {
    try {
      return await lockSession(file, (error) => {
        const live = this.sessions.get(sessionKey);
        if (live) this.setStatus(live, "error", `session file lock lost: ${error.message}`);
      });
    } catch (error) {
      if (isLockedError(error)) {
        const holder: SessionHolder = { by: "canopy" };
        throw new ProtocolError(HOST_ERROR.locked, `locked: ${file}`, { holder });
      }
      throw error;
    }
  }

  private require(sessionKey: string): LiveSession {
    const live = this.sessions.get(sessionKey);
    if (!live) throw new ProtocolError(HOST_ERROR.unknownSession, `unknownSession: ${sessionKey}`);
    return live;
  }

  private denyList(role: "terminal" | "node"): readonly DenyEntry[] {
    const lists = this.options.denyLists ?? { node: NODE_DENY_LIST, terminal: TERMINAL_DENY_LIST };
    return role === "node" ? lists.node : lists.terminal;
  }

  /**
   * `waiting` while a dialog waits for an answer, `running` during a turn, `waiting` while the
   * session's pi children live and for {@link CHILD_GRACE_MS} after the last exits, else `idle`.
   * Only `idle` lets the server call the node done or close it (option1-rewrite.md S42a).
   */
  private refreshStatus(sessionKey: string): void {
    const live = this.sessions.get(sessionKey);
    if (live === undefined) return;
    if (this.dialogs.countFor(sessionKey) > 0) return this.setStatus(live, "waiting");
    if (live.running) return this.setStatus(live, "running");
    const children = this.children.count(sessionKey);
    if (children > 0) return this.setStatus(live, "waiting", subagentsDetail(children));
    if (live.childGrace !== undefined) return;
    this.setStatus(live, "idle");
  }

  private childList(sessionKey: string): PiChild[] {
    return this.children.children(sessionKey).map(({ pid, sessionFile }) => ({
      pid,
      ...(sessionFile === undefined ? {} : { sessionFile }),
    }));
  }

  private commandList(sessionKey: string): { ageMs: number }[] {
    return this.children.commandAges(sessionKey).map((ageMs) => ({ ageMs }));
  }

  private commandsChanged(sessionKey: string): void {
    if (!this.sessions.has(sessionKey)) return;
    this.options.onCommands?.({ sessionKey, commands: this.commandList(sessionKey) });
  }

  private childrenChanged(sessionKey: string): void {
    const live = this.sessions.get(sessionKey);
    if (live === undefined) return;
    this.options.onChildren?.({ sessionKey, children: this.childList(sessionKey) });
    if (this.children.count(sessionKey) === 0 && !live.running) {
      clearTimeout(live.childGrace);
      live.childGrace = setTimeout(() => {
        live.childGrace = undefined;
        this.refreshStatus(sessionKey);
      }, CHILD_GRACE_MS);
    }
    this.refreshStatus(sessionKey);
  }

  private setStatus(live: LiveSession, status: SessionStatus, detail?: string): void {
    if (live.status === status && detail === undefined) return;
    live.status = status;
    this.options.onStatus({ sessionKey: live.key, status, ...(detail ? { detail } : {}) });
  }
}

function subagentsDetail(count: number): string {
  return `${count} ${count === 1 ? "subagent" : "subagents"} running`;
}

function toImages(
  images: { mimeType: string; data: string }[] | undefined,
): ImageContent[] | undefined {
  return images?.map((image) => ({ type: "image", mimeType: image.mimeType, data: image.data }));
}

/** `createAgentSession({ tools })` is an allowlist, so it must name the proxy tools (SP11). */
function withCanopyTools(
  activeTools: string[],
  canopyTools: readonly { name: string }[],
): string[] {
  const missing = canopyTools
    .map((tool) => tool.name)
    .filter((name) => !activeTools.includes(name));
  return [...activeTools, ...missing];
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The pi session manager `session.open` asks for. `existing` is true when it holds entries some
 * other host may have left half-done: a reopened file, or a fork cut from a session mid-turn.
 */
async function sessionManagerFor(
  sdk: Sdk,
  params: Params<"session.open">,
): Promise<{ sessionManager: SessionManager; existing: boolean }> {
  const { cwd, forkFrom, sessionDir } = params;
  if (params.forkLeaf !== undefined || params.reuseSessionId === true) {
    if (forkFrom === undefined || sessionDir === undefined) {
      throw new ProtocolError(
        INVALID_PARAMS,
        "forkLeaf and reuseSessionId need forkFrom and sessionDir",
      );
    }
    const file = await writeSessionFork({
      source: forkFrom,
      cwd,
      sessionDir,
      reuseSessionId: params.reuseSessionId === true,
      ...(params.forkLeaf === undefined ? {} : { leafId: params.forkLeaf }),
    }).catch((error: unknown) => {
      if (error instanceof ForkSourceError) throw new ProtocolError(INVALID_PARAMS, error.message);
      throw error;
    });
    return { sessionManager: sdk.SessionManager.open(file, sessionDir), existing: true };
  }
  if (forkFrom !== undefined) {
    return {
      sessionManager: sdk.SessionManager.forkFrom(forkFrom, cwd, sessionDir),
      existing: false,
    };
  }
  if (params.file !== undefined) {
    // The file names the folder the session started in, which can have moved since.
    return {
      sessionManager: sdk.SessionManager.open(params.file, sessionDir, cwd),
      existing: true,
    };
  }
  return { sessionManager: sdk.SessionManager.create(cwd, sessionDir), existing: false };
}
