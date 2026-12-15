/**
 * The sessions one host runs, keyed by the server's session key. Owns the write lock on each
 * session file (one writer per file, option1-rewrite.md "Durability"), numbers events, keeps the
 * replay buffer and reports status.
 */
import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import type { ImageContent } from "@earendil-works/pi-ai";
import type { InlineExtension, ModelRuntime } from "@earendil-works/pi-coding-agent";
import { lock } from "proper-lockfile";
import { ProtocolError } from "@/features/protocol/connection";
import {
  HOST_ERROR,
  type HostClass,
  type ParamsOut,
  type PiEvent,
  type ResultIn,
  type ServerToHost,
  type SessionEvent,
  type SessionStatus,
} from "@/features/protocol/messages";
import type { Sdk } from "@/features/sdk/load-sdk";
import { EntryTail } from "./entry-tail";
import { type DenyEntry, NODE_DENY_LIST, TERMINAL_DENY_LIST } from "./deny-list-loader";
import { EventStream, type Replay } from "./event-stream";
import { createPiSession, disposePiSession, LoadQueue, type OpenedSession } from "./open-session";

/** `requestId` belongs to the connection, which answers a repeated request; the registry never sees it. */
type Params<M extends keyof typeof ServerToHost> = Omit<
  ParamsOut<typeof ServerToHost, M>,
  "requestId"
>;
type Result<M extends keyof typeof ServerToHost> = ResultIn<typeof ServerToHost, M>;

export interface StatusUpdate {
  sessionKey: string;
  status: SessionStatus;
  detail?: string;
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
}

interface LiveSession {
  key: string;
  file: string;
  opened: OpenedSession;
  stream: EventStream;
  tail: EntryTail;
  status: SessionStatus;
  unsubscribe: () => void;
  release: () => Promise<void>;
}

/** proper-lockfile refreshes the lock's mtime this often; another host takes it over after `stale`. */
const LOCK_OPTIONS = { realpath: false, stale: 10_000, update: 5_000, retries: 0 } as const;

export class SessionRegistry {
  private readonly sessions = new Map<string, LiveSession>();
  /** Keys being opened, so a second open of the same key fails before it loads anything. */
  private readonly opening = new Set<string>();
  /** Last seq per key for the host's life, so a reopened session keeps counting up. */
  private readonly lastSeqs = new Map<string, number>();
  private readonly loads = new LoadQueue();

  constructor(private readonly options: SessionRegistryOptions) {}

  /** Open sessions plus those still opening. */
  get size(): number {
    return this.sessions.size + this.opening.size;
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
    if (params.canopyTools.length > 0) {
      throw new ProtocolError(HOST_ERROR.unsupported, "unsupported: canopy tools (slice 25)");
    }
    this.opening.add(sessionKey);
    try {
      return await this.openLocked(params);
    } finally {
      this.opening.delete(sessionKey);
    }
  }

  private async openLocked(params: Params<"session.open">): Promise<Result<"session.open">> {
    const { sdk } = this.options;
    const { sessionKey, cwd } = params;
    const sessionManager = params.file
      ? sdk.SessionManager.open(params.file, params.sessionDir)
      : sdk.SessionManager.create(cwd, params.sessionDir);
    const loaded = sessionManager.getEntries().length;
    const file = sessionManager.getSessionFile();
    if (!file) throw new Error(`session manager for ${sessionKey} has no file`);
    // pi writes a new session's file (and its folder) only after the first reply; the lock needs
    // the folder now.
    await mkdir(dirname(file), { recursive: true });

    const release = await this.takeLock(sessionKey, file);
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
          deny: this.denyList(params.role),
          ...(params.model ? { model: params.model } : {}),
          ...(params.thinking ? { thinking: params.thinking } : {}),
          ...(params.activeTools ? { activeTools: params.activeTools } : {}),
        },
      );
    } catch (error) {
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
      file,
      opened,
      stream,
      tail: new EntryTail(() => sessionManager.getEntries(), loaded, send),
      status: "idle",
      unsubscribe: () => {},
      release,
    };
    live.unsubscribe = opened.session.subscribe((event) => {
      send({ ...event });
      live.tail.after(event.type);
      if (event.type === "agent_start") this.setStatus(live, "running");
      else if (event.type === "agent_settled") this.setStatus(live, "idle");
    });
    this.sessions.set(sessionKey, live);
    live.tail.flush();
    this.options.onStatus({ sessionKey, status: "idle" });
    return {
      file,
      piSessionId: opened.session.sessionId,
      lastSeq: stream.lastSeq,
      warnings: [
        ...opened.warnings,
        ...opened.denied.map((entry) => `denied ${entry.name}: ${entry.reason}`),
      ],
    };
  }

  /** Accepted once pi has started or queued the prompt; the run itself streams as events. */
  async prompt(params: Params<"session.prompt">): Promise<Result<"session.prompt">> {
    const live = this.require(params.sessionKey);
    await new Promise<void>((resolve, reject) => {
      let accepted = false;
      live.opened.session
        .prompt(params.text, {
          images: toImages(params.images),
          source: "rpc",
          preflightResult: () => {
            accepted = true;
            resolve();
          },
        })
        .catch((error: unknown) => {
          if (!accepted) reject(error);
          else this.setStatus(live, "error", errorText(error));
        });
    });
    return { ok: true };
  }

  async steer(params: Params<"session.steer">): Promise<Result<"session.steer">> {
    const live = this.require(params.sessionKey);
    await live.opened.session.steer(params.text, toImages(params.images), { source: "rpc" });
    return { ok: true };
  }

  async followUp(params: Params<"session.followUp">): Promise<Result<"session.followUp">> {
    const live = this.require(params.sessionKey);
    await live.opened.session.followUp(params.text, toImages(params.images), { source: "rpc" });
    return { ok: true };
  }

  async abort(params: Params<"session.abort">): Promise<Result<"session.abort">> {
    await this.require(params.sessionKey).opened.session.abort();
    return { ok: true };
  }

  /** Resolves once the compaction finished; its entry arrives as a `canopy_entries` event. */
  async compact(params: Params<"session.compact">): Promise<Result<"session.compact">> {
    const live = this.require(params.sessionKey);
    await live.opened.session.compact(params.instructions);
    live.tail.flush();
    return { ok: true };
  }

  replay(params: Params<"session.replay">): Replay {
    return this.require(params.sessionKey).stream.replay(params.sinceSeq);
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
      return await lock(file, {
        ...LOCK_OPTIONS,
        onCompromised: (error) => {
          const live = this.sessions.get(sessionKey);
          if (live) this.setStatus(live, "error", `session file lock lost: ${error.message}`);
        },
      });
    } catch (error) {
      if (isLockedError(error)) {
        throw new ProtocolError(HOST_ERROR.locked, `locked: ${file}`);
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

  private setStatus(live: LiveSession, status: SessionStatus, detail?: string): void {
    if (live.status === status && detail === undefined) return;
    live.status = status;
    this.options.onStatus({ sessionKey: live.key, status, ...(detail ? { detail } : {}) });
  }
}

function toImages(
  images: { mimeType: string; data: string }[] | undefined,
): ImageContent[] | undefined {
  return images?.map((image) => ({ type: "image", mimeType: image.mimeType, data: image.data }));
}

function isLockedError(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ELOCKED";
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
