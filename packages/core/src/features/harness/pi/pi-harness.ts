/**
 * The `Harness` port on pi hosts (HP-2, AC-H2). Sessions run as `node` sessions on `tree` hosts,
 * so canopy's tools arrive through `canopy-node`'s proxy tools (CT-2) and the system prompt through
 * its `before_agent_start` hook. Hosts outlive the server: after a restart `attach` takes back a
 * session a host still holds, else resumes its file on a new host.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  HostToServer,
  ParamsIn,
  ParamsOut,
  ResultIn,
  ServerToHost,
  SessionStatus,
  ToolDescriptor,
} from "@pi-canopy/host/protocol/messages";
import type { Models } from "@earendil-works/pi-ai";
import { readSessionFile } from "@pi-canopy/host/protocol/read-session";
import {
  defaultAgentDir,
  type ReleaseChoice,
  resolveRelease,
} from "@pi-canopy/host/protocol/release";
import { JsonObjectSchema } from "@pi-canopy/shared/json";
import type { ModelRef } from "@pi-canopy/shared/threads/thread-requests";
import type { Logger } from "pino";
import type {
  AttachRequest,
  CanopyTool,
  Delivery,
  DeliveryOutcome,
  Harness,
  HealthReport,
  SessionActivity,
  StartFailure,
  StartRequest,
  Unsubscribe,
} from "../port/harness";
import type { HarnessEventListener } from "../port/events";
import { BackgroundRunIdSchema, type SessionId, type TurnId, TurnIdSchema } from "../port/ids";
import type { OneShotRequest, OneShotResult } from "../port/one-shot";
import { err, ok, type Result, UNKNOWN_SESSION, type UnknownSession } from "../port/result";
import type { TranscriptEntry } from "../port/transcript";
import { BackgroundRuns } from "./background/background-runs";
import { checkInstalled, checkLoggedIn } from "./health";
import { HostClient } from "./hosts/host-client";
import { HostManager, type HostLostReason } from "./hosts/host-manager";
import { SessionRouter } from "./hosts/session-router";
import { createKeyedLock } from "./keyed-lock";
import { runOneShot } from "./models/one-shot";
import { createPiModels } from "./models/pi-models";
import { decodeSessionId, encodeSessionId, type PiSessionRef } from "./session-id";
import { transcriptFromEntries } from "./transcript/pi-transcript";

export interface PiHarnessOptions {
  /** Host records, sockets, release snapshots, session files and prompts live under it. */
  readonly dataDir: string;
  readonly logsDir: string;
  readonly log: Pick<Logger, "info" | "warn" | "error">;
  /** pi's agent dir; default `PI_CODING_AGENT_DIR` or `~/.pi/agent`. */
  readonly agentDir?: string;
  /** The environment hosts start from; default `process.env`. */
  readonly env?: NodeJS.ProcessEnv;
  /** Tests: pick the release without reading `agentDir`. */
  readonly resolveRelease?: () => ReleaseChoice;
  /** The small model of the pi section in Settings (SC-4); absent: a one-shot has none to use. */
  readonly smallModel?: () => ModelRef | undefined;
  /** Tests: replaces the pi-ai models built on `agentDir`'s `auth.json`. */
  readonly models?: Pick<Models, "getAvailable" | "getModel" | "completeSimple">;
}

/** The port, less the identity and capability grants (slice C sets those with the events). */
type Grant = Omit<Harness, "id" | "capabilities">;

interface LiveSession {
  /** `file` is empty until the first open returns it. */
  ref: PiSessionRef;
  readonly systemPrompt: string;
  tools: readonly CanopyTool[];
  /** The host session's status, as the host last reported it (or as a prompt implies). */
  status: SessionStatus;
  /** The port turn the running pi run carries. */
  turnId: TurnId | undefined;
  readonly listeners: Set<HarnessEventListener>;
  /** Woken on every status change. */
  readonly statusWaiters: Set<() => void>;
  open: { readonly host: HostClient; readonly unregister: () => void } | undefined;
}

type HostConnection = HostClient["connection"];
type HostRequest<M extends keyof typeof ServerToHost> = ParamsIn<typeof ServerToHost, M>;

/** The session key `health` reserves a host slot under while it checks a host starts. */
const HEALTH_PROBE_KEY = "pi-health-probe";

export class PiHarness implements Grant {
  readonly id = "pi" as const;
  private readonly router: SessionRouter;
  private readonly manager: HostManager;
  private started: Promise<void> | undefined;
  private readonly sessions = new Map<string, LiveSession>();
  /** One open at a time per session. */
  private readonly sessionLock = createKeyedLock();
  /** One `session.open` at a time per host (SP5). */
  private readonly hostLock = createKeyedLock();
  private readonly background: BackgroundRuns;
  private readonly agentDir: string;
  private piModels: Pick<Models, "getAvailable" | "getModel" | "completeSimple"> | undefined;

  constructor(private readonly options: PiHarnessOptions) {
    this.agentDir = options.agentDir ?? defaultAgentDir(options.env);
    this.background = new BackgroundRuns({ dataDir: options.dataDir, log: options.log });
    this.router = new SessionRouter({ log: options.log, background: this.background });
    this.manager = new HostManager({
      dataDir: options.dataDir,
      logsDir: options.logsDir,
      log: options.log,
      bind: this.router.bind,
      onHostLost: (_record, reason, keys) => this.router.hostLost(keys, reason),
      ...(options.agentDir === undefined ? {} : { agentDir: options.agentDir }),
      ...(options.env === undefined ? {} : { env: options.env }),
      ...(options.resolveRelease === undefined ? {} : { resolveRelease: options.resolveRelease }),
    });
  }

  async health(): Promise<HealthReport> {
    const release = (this.options.resolveRelease ?? (() => resolveRelease(this.agentDir)))();
    const missing = checkInstalled(release);
    if (missing !== undefined) return missing;
    const loggedOut = await checkLoggedIn({ models: this.models(), agentDir: this.agentDir });
    if (loggedOut !== undefined) return loggedOut;
    try {
      const hosts = await this.hosts();
      await hosts.acquire("tree", HEALTH_PROBE_KEY);
      hosts.releaseSession(HEALTH_PROBE_KEY);
      return { kind: "available" };
    } catch (error) {
      this.options.log.warn({ err: error }, "pi host did not start");
      return {
        kind: "unavailable",
        reason: `The pi host did not start: ${messageOf(error)}`,
        fixHint: `Check the host log in ${this.options.logsDir}, then run \`pi\` in a terminal to see whether pi itself starts.`,
      };
    }
  }

  async start(request: StartRequest): Promise<Result<SessionId, StartFailure>> {
    const key = `pi-${randomUUID()}`;
    await this.savePrompt(key, request.systemPrompt);
    const live: LiveSession = {
      ref: { key, file: "", cwd: request.cwd },
      systemPrompt: request.systemPrompt,
      tools: request.tools,
      status: "idle",
      turnId: undefined,
      listeners: new Set(),
      statusWaiters: new Set(),
      open: undefined,
    };
    try {
      const file = await this.open(live, {
        cwd: request.cwd,
        sessionDir: join(this.options.dataDir, "sessions"),
        ...(request.model === undefined
          ? {}
          : { model: { provider: request.model.provider, modelId: request.model.id } }),
      });
      live.ref = { ...live.ref, file };
      this.sessions.set(key, live);
      return ok(encodeSessionId(live.ref));
    } catch (error) {
      this.options.log.warn({ err: error, cwd: request.cwd }, "pi session did not start");
      return err({
        kind: "unavailable",
        reason: `pi could not open a session: ${messageOf(error)}`,
        fixHint: `Check the host log in ${this.options.logsDir}.`,
      });
    }
  }

  async attach(request: AttachRequest): Promise<Result<void, UnknownSession>> {
    const ref = decodeSessionId(request.sessionId);
    if (ref === undefined) return err(UNKNOWN_SESSION);
    const known = this.sessions.get(ref.key);
    if (known !== undefined) {
      known.tools = request.tools;
      return ok(undefined);
    }
    const systemPrompt = await this.loadPrompt(ref.key);
    if (systemPrompt === undefined) return err(UNKNOWN_SESSION);
    const live: LiveSession = {
      ref,
      systemPrompt,
      tools: request.tools,
      status: "idle",
      turnId: undefined,
      listeners: new Set(),
      statusWaiters: new Set(),
      open: undefined,
    };
    try {
      await this.reopen(live);
    } catch (error) {
      this.options.log.warn({ err: error, key: ref.key }, "pi session did not reattach");
      return err(UNKNOWN_SESSION);
    }
    this.sessions.set(ref.key, live);
    return ok(undefined);
  }

  async deliver(delivery: Delivery): Promise<Result<DeliveryOutcome, UnknownSession>> {
    const live = await this.ensureOpen(delivery.sessionId);
    if (live?.open === undefined) return err(UNKNOWN_SESSION);
    const connection = live.open.host.connection;
    const { found } = await connection.request("session.hasRequest", {
      sessionKey: live.ref.key,
      requestId: delivery.requestId,
    });
    if (found) return ok({ kind: "duplicate" });
    const message = toMessage(delivery);
    const running = live.status === "running" || live.status === "waiting";
    if (running && live.turnId !== undefined && delivery.whenBusy !== "interrupt") {
      await connection.request("session.prompt", { ...message, whenBusy: delivery.whenBusy });
      return ok(
        delivery.whenBusy === "steer"
          ? { kind: "steered", turnId: live.turnId }
          : { kind: "queued" },
      );
    }
    if (running) await this.stopRun(live, connection);
    const turnId = TurnIdSchema.parse(`turn-${randomUUID()}`);
    live.turnId = turnId;
    this.setStatus(live, "running");
    try {
      await connection.request("session.prompt", message);
    } catch (error) {
      live.turnId = undefined;
      this.setStatus(live, "idle");
      throw error;
    }
    return ok({ kind: "started", turnId });

    function toMessage(d: Delivery): HostRequest<"session.prompt"> {
      const text = d.parts.flatMap((part) => (part.type === "text" ? [part.markdown] : []));
      const images = d.parts.flatMap((part) =>
        part.type === "image" ? [{ mimeType: part.mimeType, data: part.data }] : [],
      );
      return {
        sessionKey: live?.ref.key ?? "",
        requestId: d.requestId,
        text: text.join("\n\n"),
        ...(images.length === 0 ? {} : { images }),
      };
    }
  }

  async abort(args: { readonly sessionId: SessionId }): Promise<Result<void, UnknownSession>> {
    const live = await this.ensureOpen(args.sessionId);
    if (live?.open === undefined) return err(UNKNOWN_SESSION);
    if (live.status !== "running" && live.status !== "waiting") return ok(undefined);
    await this.stopRun(live, live.open.host.connection);
    return ok(undefined);
  }

  async activity(args: {
    readonly sessionId: SessionId;
  }): Promise<Result<SessionActivity, UnknownSession>> {
    const live = this.known(args.sessionId);
    if (live === undefined) return err(UNKNOWN_SESSION);
    const running = live.status === "running" || live.status === "waiting";
    if (running && live.turnId !== undefined) return ok({ kind: "running", turnId: live.turnId });
    const runs = (await this.background.liveRuns(live.ref.key)).map((run) => ({
      runId: BackgroundRunIdSchema.parse(run.runId),
      kind: run.kind,
      label: run.label,
    }));
    const [head, ...others] = runs;
    return ok(
      head === undefined ? { kind: "idle" } : { kind: "background", runs: [head, ...others] },
    );
  }

  async transcript(args: {
    readonly sessionId: SessionId;
  }): Promise<Result<readonly TranscriptEntry[], UnknownSession>> {
    const ref = decodeSessionId(args.sessionId);
    if (ref === undefined) return err(UNKNOWN_SESSION);
    const live = this.sessions.get(ref.key);
    // An idle session needs no host: its file is read as it is. Only a session this harness
    // started (its prompt is saved) is one it knows.
    if (live === undefined && (await this.loadPrompt(ref.key)) === undefined) {
      return err(UNKNOWN_SESSION);
    }
    const { file, cwd } = live?.ref ?? ref;
    if (file === "") return ok([]);
    const contents = await readSessionFile(file);
    return ok(
      transcriptFromEntries({ entries: contents.entries, cwd: contents.header?.cwd ?? cwd }),
    );
  }

  oneShot(request: OneShotRequest): Promise<OneShotResult> {
    return runOneShot({
      models: this.models(),
      model: this.options.smallModel?.(),
      request,
    });
  }

  subscribe(args: {
    readonly sessionId: SessionId;
    readonly listener: HarnessEventListener;
  }): Result<Unsubscribe, UnknownSession> {
    const live = this.known(args.sessionId);
    if (live === undefined) return err(UNKNOWN_SESSION);
    live.listeners.add(args.listener);
    return ok(() => live.listeners.delete(args.listener));
  }

  /** Closes every session's socket; hosts keep the sessions for the next start (a restart). */
  detach(): void {
    for (const live of this.sessions.values()) live.open?.unregister();
    this.sessions.clear();
    this.background.dispose();
    this.manager.detach();
  }

  /** Stops every host: uninstall, tests. */
  async shutdown(): Promise<void> {
    for (const live of this.sessions.values()) live.open?.unregister();
    this.sessions.clear();
    this.background.dispose();
    await this.manager.shutdownAll({ graceful: false });
  }

  // Sessions.

  private models(): Pick<Models, "getAvailable" | "getModel" | "completeSimple"> {
    this.piModels ??=
      this.options.models ??
      createPiModels({ agentDir: this.agentDir, env: this.options.env ?? process.env });
    return this.piModels;
  }

  private hosts(): Promise<HostManager> {
    this.started ??= this.manager.start();
    return this.started.then(() => this.manager);
  }

  private known(sessionId: SessionId): LiveSession | undefined {
    const ref = decodeSessionId(sessionId);
    return ref === undefined ? undefined : this.sessions.get(ref.key);
  }

  /** The session, reopened if its host went away since. */
  private async ensureOpen(sessionId: SessionId): Promise<LiveSession | undefined> {
    const live = this.known(sessionId);
    if (live === undefined || live.open !== undefined) return live;
    await this.reopen(live);
    return live;
  }

  /** Takes the session back from the host that holds it, else resumes its file on a new host. */
  private reopen(live: LiveSession): Promise<void> {
    return this.sessionLock(live.ref.key, async () => {
      if (live.open !== undefined) return;
      const hosts = await this.hosts();
      const holder = hosts.hostFor(live.ref.key);
      if (holder === undefined) {
        await this.open(live, { cwd: live.ref.cwd, file: live.ref.file });
        return;
      }
      live.open = { host: holder, unregister: this.register(live) };
      const now = await holder.connection.request("session.replay", {
        sessionKey: live.ref.key,
        sinceSeq: Number.MAX_SAFE_INTEGER,
      });
      // The run folders of a child that outlived the server are noted again.
      if (now.children !== undefined) await this.background.children(live.ref.key, now.children);
      if (now.status !== undefined && now.status !== "closed") {
        // A run that outlived the server gets a fresh turn id: the old one died with the server.
        if (now.status === "running" || now.status === "waiting") {
          live.turnId = TurnIdSchema.parse(`turn-${randomUUID()}`);
        }
        this.setStatus(live, now.status);
      }
    });
  }

  /** Opens a new host session for `live` and returns its file. */
  private async open(
    live: LiveSession,
    source: Pick<HostRequest<"session.open">, "cwd" | "file" | "sessionDir" | "model">,
  ): Promise<string> {
    const hosts = await this.hosts();
    const unregister = this.register(live);
    try {
      const host = await hosts.acquire("tree", live.ref.key);
      const opened = await this.hostLock(host.hostId, () =>
        host.connection.request("session.open", {
          sessionKey: live.ref.key,
          requestId: randomUUID(),
          role: "node",
          ...source,
          canopyTools: live.tools.map(toDescriptor),
        }),
      ).catch((error: unknown) => {
        hosts.releaseSession(live.ref.key);
        throw error;
      });
      for (const warning of opened.warnings) {
        this.options.log.warn({ key: live.ref.key, warning }, "pi session warning");
      }
      live.open = { host, unregister };
      this.setStatus(live, "idle");
      return opened.file;
    } catch (error) {
      unregister();
      throw error;
    }
  }

  private register(live: LiveSession): () => void {
    return this.router.register(live.ref.key, {
      event: () => {},
      status: (status) => this.setStatus(live, status),
      lost: (reason) => this.onLost(live, reason),
      tool: (request, signal) => runTool(live.tools, request, signal),
      hook: async (request) =>
        request.hook === "before_agent_start"
          ? { systemPromptAppend: live.systemPrompt, messages: [] }
          : { messages: [] },
    });
  }

  private setStatus(live: LiveSession, status: SessionStatus): void {
    live.status = status;
    if (status !== "running" && status !== "waiting") live.turnId = undefined;
    for (const wake of live.statusWaiters) wake();
  }

  private onLost(live: LiveSession, reason: HostLostReason): void {
    this.options.log.warn({ key: live.ref.key, reason }, "pi session's host went away");
    live.open?.unregister();
    live.open = undefined;
    this.setStatus(live, "closed");
  }

  /** Aborts the running pi run and waits until the session reports it ended. */
  private async stopRun(live: LiveSession, connection: HostConnection): Promise<void> {
    const ended = new Promise<void>((resolve) => {
      const check = () => {
        if (live.status === "running" || live.status === "waiting") return;
        live.statusWaiters.delete(check);
        resolve();
      };
      live.statusWaiters.add(check);
    });
    await connection.request("session.abort", { sessionKey: live.ref.key });
    await ended;
  }

  private async savePrompt(key: string, systemPrompt: string): Promise<void> {
    const dir = join(this.options.dataDir, "prompts");
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, `${key}.md`), systemPrompt);
  }

  private async loadPrompt(key: string): Promise<string | undefined> {
    return readFile(join(this.options.dataDir, "prompts", `${key}.md`), "utf8").catch(
      () => undefined,
    );
  }
}

function toDescriptor(tool: CanopyTool): ToolDescriptor {
  return {
    name: tool.name,
    label: tool.name,
    description: tool.description,
    parameters: tool.parameters,
  };
}

async function runTool(
  tools: readonly CanopyTool[],
  request: ParamsOut<typeof HostToServer, "canopy.tool">,
  signal: AbortSignal,
): Promise<ResultIn<typeof HostToServer, "canopy.tool">> {
  const tool = tools.find((candidate) => candidate.name === request.name);
  const parsed = JsonObjectSchema.safeParse(request.args);
  if (tool === undefined || !parsed.success) {
    const text =
      tool === undefined
        ? `canopy tool ${request.name} is not available in this session`
        : `canopy tool ${request.name} needs an object as its input`;
    return { content: [{ type: "text", text }], isError: true };
  }
  try {
    const result = await tool.execute({ callId: request.toolCallId, input: parsed.data, signal });
    return {
      content: [{ type: "text", text: result.text }],
      isError: result.kind === "error",
    };
  } catch (error) {
    return { content: [{ type: "text", text: messageOf(error) }], isError: true };
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
