/**
 * The `Harness` port on pi hosts (HP-2, AC-H2). Sessions run as `node` sessions on `tree` hosts,
 * so canopy's tools arrive through `canopy-node`'s proxy tools (CT-2) and the system prompt through
 * its `before_agent_start` hook. Hosts outlive the server: after a restart `attach` takes back a
 * session a host still holds, else resumes its file on a new host.
 */
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { isLostConnection, ProtocolError } from "@pi-canopy/host/protocol/connection";
import {
  type DenyEntry,
  NODE_DENY_LIST,
  REPLACED_DENY_LIST,
  TERMINAL_DENY_LIST,
} from "@pi-canopy/host/protocol/deny-defaults";
import {
  type DialogRequest,
  HOST_ERROR,
  type HostToServer,
  type ParamsIn,
  type ParamsOut,
  type ResultIn,
  type ServerToHost,
  SessionHolder,
  type SessionStatus,
  ThinkingLevel as PiThinkingLevel,
  type ToolDescriptor,
} from "@pi-canopy/host/protocol/messages";
import type { Models } from "@earendil-works/pi-ai";
import { readSessionFile } from "@pi-canopy/host/protocol/read-session";
import type { OrdinalEntry } from "@pi-canopy/host/protocol/session-entries";
import {
  defaultAgentDir,
  type ReleaseChoice,
  resolveRelease,
} from "@pi-canopy/host/protocol/release";
import { JsonObjectSchema } from "@pi-canopy/shared/json";
import type { HarnessSettingsView } from "@pi-canopy/shared/settings/harness-settings";
import type { DenyLists } from "@pi-canopy/shared/settings/pi-panel";
import type { SessionCommand } from "@pi-canopy/shared/threads/commands/session-commands";
import {
  DEFAULT_SKILL_MODE,
  type SkillModes,
  type Switches,
} from "@pi-canopy/shared/settings/project-settings";
import type { ModelRef, ThinkingLevel } from "@pi-canopy/shared/threads/thread-requests";
import type { Logger } from "pino";
import { z } from "zod";
import type {
  ApprovalDecision,
  CapabilityGrants,
  CompactFailure,
  RetryFailure,
  ForkFailure,
  ForkRequest,
  PendingFailure,
} from "../port/capabilities";
import type {
  AttachRequest,
  CanopyTool,
  Delivery,
  DeliveryOutcome,
  Harness,
  HarnessModels,
  HealthReport,
  ResumeFailure,
  ResumeRequest,
  ResumedSession,
  SavedSession,
  SessionActivity,
  SessionGuard,
  SessionProcess,
  StartFailure,
  StartRequest,
  Unsubscribe,
} from "../port/harness";
import { isCommandText } from "../port/command-text";
import type { HarnessEvent, HarnessEventListener } from "../port/events";
import type { DetectedExtension } from "../port/extensions";
import {
  type AskId,
  BackgroundRunIdSchema,
  type RequestId,
  RequestIdSchema,
  type SessionId,
  TurnIdSchema,
} from "../port/ids";
import type { OneShotRequest, OneShotResult } from "../port/one-shot";
import {
  err,
  ok,
  type Result,
  SESSION_BUSY,
  type SessionBusy,
  UNKNOWN_SESSION,
  type UnknownSession,
} from "../port/result";
import type { TranscriptEntry } from "../port/transcript";
import { readAgentProfiles } from "./agent-profiles";
import { askOf, dialogAnswer, type OpenAsk } from "./asks/dialog-asks";
import { BackgroundRuns } from "./background/background-runs";
import { PiEventMapper } from "./events/event-mapper";
import { HeldApprovals } from "./guard/held-approvals";
import { nodePolicy } from "./guard/node-policy";
import { oldHostReadFolders } from "./guard/old-host-reads";
import { checkInstalled, checkLoggedIn } from "./health";
import { HostClient } from "./hosts/host-client";
import { HostManager, type HostLostReason } from "./hosts/host-manager";
import { withSupport } from "./extension-support";
import { snapshotsDir } from "./hosts/release-snapshot";
import { SessionRouter } from "./hosts/session-router";
import { createDeferred, type Deferred } from "@/lib/deferred";
import { createKeyedLock } from "@/lib/keyed-lock";
import { runOneShot } from "./models/one-shot";
import { agentDirStamp, HostModelList } from "./models/host-model-list";
import { hostModelOption, listPiModels, withPiDefault } from "./models/pi-model-list";
import { loadPiModels } from "./models/pi-models";
import { decodeSessionId, encodeSessionId, type PiSessionRef } from "./session-id";
import { switchedOff } from "./installs/switches/session-deny";
import { piSettingsView } from "./settings/settings-view";
import { piSetupGuide, type SearchSkills } from "./setup/setup-guide";
import { createSkillSearch } from "./installs/catalogs/skills-sh";
import { forkPath } from "./transcript/fork-path";
import { settingsFromEntries } from "./transcript/session-settings";
import { transcriptFromEntries } from "./transcript/pi-transcript";
import { toolCallView } from "./transcript/tool-calls";

export interface PiHarnessOptions {
  /** Host records, sockets, release snapshots, session files and prompts live under it. */
  readonly dataDir: string;
  readonly logsDir: string;
  readonly log: Pick<Logger, "info" | "warn" | "error">;
  /** pi's agent dir; default `PI_CODING_AGENT_DIR` or `~/.pi/agent`. */
  readonly agentDir?: string;
  /** Canopy's config and data folders: no node touches them, except its own folder inside. */
  readonly protectedPaths?: readonly string[];
  /** The environment hosts start from; default `process.env`. */
  readonly env?: NodeJS.ProcessEnv;
  /** Tests: pick the release without reading `agentDir`. */
  readonly resolveRelease?: () => ReleaseChoice;
  /** The small model of the pi section in Settings (SC-4); absent: a one-shot has none to use. */
  readonly smallModel?: () => ModelRef | undefined;
  /**
   * The deny lists saved in Settings, read when a session opens. A host class without one uses
   * canopy's default list.
   */
  readonly denyLists?: () => Partial<DenyLists>;
  /**
   * Settings' extension switches and skill modes for a session in `cwd`, read when it opens. An
   * extension without a switch is on. Absent: every extension is on, and skills load as in pi.
   */
  readonly switches?: (cwd: string) => {
    readonly extensions: Readonly<Switches>;
    readonly skills: Readonly<SkillModes>;
  };
  /** The setup agent's catalog search; default skills.sh. */
  readonly searchSkills?: SearchSkills;
  /** Tests: replaces the pi-ai models built on `agentDir`'s `auth.json`. */
  readonly models?: Pick<Models, "getAvailable" | "getModel" | "completeSimple">;
}

interface LiveSession {
  /** `file` is empty until the first open returns it. */
  ref: PiSessionRef;
  /** Where it opens. `ref.cwd` is where it started, and stays: the session's id is made of it. */
  cwd: string;
  readonly systemPrompt: string;
  tools: readonly CanopyTool[];
  guard: SessionGuard;
  process: SessionProcess;
  /** Calls that use the session's host now, or wait for it to open. It cannot sleep meanwhile. */
  uses: number;
  /** The host session's status, as the host last reported it. */
  status: SessionStatus;
  readonly listeners: Set<HarnessEventListener>;
  /** Woken on every status change and every turn start or end. */
  readonly statusWaiters: Set<() => void>;
  /** pi events → port events; it owns the running turn. Set while the session is open. */
  mapper: PiEventMapper | undefined;
  /** Background runs last reported busy, by run id. */
  readonly busyRuns: Set<string>;
  /** Background changes apply one at a time. */
  backgroundSync: Promise<void>;
  /** The running compaction. pi refuses a prompt during one it was asked for. */
  compaction: Compaction | undefined;
  /** Compactions pi ended, so a reattach can tell one that ended before its snapshot was read. */
  compactionsEnded: number;
  /** The extension dialogs that wait for an answer, by ask id. */
  readonly asks: Map<string, OpenAsk>;
  readonly approvals: HeldApprovals;
  /** A command of the run waits for other work on this machine to end. */
  isQueued: boolean;
  /** When each shell command that runs now started, as the host last said. */
  latestCommands: readonly number[];
  /** The same as shown: behind `latestCommands` for {@link COMMAND_GRACE_MS} after the last ended. */
  commandStarts: readonly number[];
  commandGrace: ReturnType<typeof setTimeout> | undefined;
  /** `stopRun` waits for the run to end, so no call may wait for the user. */
  isStopping: boolean;
  /** Set while a session is taken back from its host: until it resolves, the turn is not known. */
  adopting: Promise<void> | undefined;
  open:
    | {
        readonly host: HostClient;
        readonly unregister: () => void;
        /** Taken over as a server before this one opened it: with that server's tools. */
        readonly isTakenOver: boolean;
      }
    | undefined;
}

interface Compaction {
  /** pi can stop it from here on; also resolved when it ends. */
  readonly started: Deferred<void>;
  readonly ended: Deferred<void>;
}

/** The turn a running pi run carries, saved beside the prompt so a restart keeps its id (F52). */
const SavedTurn = z.object({ turnId: TurnIdSchema, requestId: RequestIdSchema });

type ApprovalHook = Extract<
  ParamsOut<typeof HostToServer, "canopy.hook">,
  { readonly hook: "approval" }
>;
type HostConnection = HostClient["connection"];
type HostRequest<M extends keyof typeof ServerToHost> = ParamsIn<typeof ServerToHost, M>;

/** Where a session's history comes from: a new file, its own file, or another session's. */
type OpenSource = Pick<
  HostRequest<"session.open">,
  | "cwd"
  | "file"
  | "checkTerminalPi"
  | "sessionDir"
  | "model"
  | "forkFrom"
  | "forkLeaf"
  | "reuseSessionId"
>;

/** The host refused the file because another process writes it. */
function heldElsewhere(error: unknown): Error | undefined {
  if (!(error instanceof ProtocolError) || error.code !== HOST_ERROR.locked) return undefined;
  const holder = z.object({ holder: SessionHolder }).safeParse(error.data).data?.holder;
  const who =
    holder?.by === "pi"
      ? `A pi in a terminal (process ${holder.pid}) has this session open.`
      : "Another pi-canopy has this session open.";
  return new Error(`${who} Close it there, then send the message again.`, { cause: error });
}

/** The same file always gets the same key, so two sessions never write one file. */
function keyOfSaved(file: string): string {
  const hash = createHash("sha256").update(file).digest("hex");
  const parts = [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20)];
  return `pi-${[...parts, hash.slice(20, 32)].join("-")}`;
}

/** The keys `start`, `fork` and `resume` make. A decoded id can hold any text, and `discard` deletes by key. */
const NEW_KEY = /^pi-[0-9a-f-]{36}$/;

/** The session key `health` reserves a host slot under while it checks a host starts. */
const HEALTH_PROBE_KEY = "pi-health-probe";

/** The extension list does not wait longer than this for a host. */
const SUPPORT_TIMEOUT_MS = 2_000;

export class PiHarness implements Harness {
  readonly id = "pi" as const;
  readonly capabilities: CapabilityGrants = {
    abort: { on: true },
    steer: { on: true },
    followUp: { on: true },
    fork: { on: true, fork: (args) => this.fork(args) },
    setModel: { on: true, setModel: (args) => this.setModel(args) },
    setThinking: { on: true, setThinking: (args) => this.setThinking(args) },
    compact: { on: true, compact: (args) => this.compact(args) },
    retry: { on: true, retry: (args) => this.retry(args) },
    backgroundWork: {
      on: true,
      backgroundRuns: async ({ sessionId }) => {
        const key = await this.keyOf(sessionId);
        return key === undefined ? err(UNKNOWN_SESSION) : ok(await this.background.views(key));
      },
      backgroundMemberFile: async ({ sessionId, ...member }) => {
        const sessionKey = await this.keyOf(sessionId);
        if (sessionKey === undefined) return err(UNKNOWN_SESSION);
        const found = await this.background.memberFile({ sessionKey, ...member });
        return found === undefined ? err({ kind: "unknown_member" }) : ok(found);
      },
      backgroundMemberTranscript: async ({ sessionId, ...member }) => {
        const sessionKey = await this.keyOf(sessionId);
        if (sessionKey === undefined) return err(UNKNOWN_SESSION);
        const found = await this.background.memberTranscript({ sessionKey, ...member });
        return found === undefined ? err({ kind: "unknown_member" }) : ok(found);
      },
    },
    usage: { on: true },
    terminal: {
      on: true,
      savedSessions: (args) => this.savedSessions(args),
      resume: (request) => this.resume(request),
    },
    // The web saves both to the project's settings (`web/src/features/harness/pi/`).
    setupSteps: {
      on: true,
      setupSteps: async () => [
        { owner: "harness", step: "pi:skills", title: "Skills", status: "todo" },
        { owner: "harness", step: "pi:extensions", title: "Extensions", status: "todo" },
      ],
      setupGuide: ({ cwd }) =>
        piSetupGuide({
          modes: () => this.options.switches?.(cwd).skills ?? {},
          searchSkills: this.searchSkills,
        }),
    },
    settingsPanel: { on: true, settingsView: () => this.settingsView() },
    toolApprovals: { on: true, resolveApproval: (args) => this.resolveApproval(args) },
    nativeAsks: { on: true, answerAsk: (args) => this.answerAsk(args) },
    agentProfiles: { on: true, agentProfiles: () => readAgentProfiles(this.agentDir) },
  };
  private readonly searchSkills: SearchSkills;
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
  private readonly turnWrites = new Map<string, Promise<void>>();
  /** The user's own models: no project's. */
  private readonly hostModels: HostModelList;
  /** The same for each project folder asked for, with what the project adds. */
  private readonly folderModels = new Map<string, HostModelList>();

  constructor(private readonly options: PiHarnessOptions) {
    this.searchSkills =
      options.searchSkills ?? createSkillSearch({ fetch: globalThis.fetch, now: Date.now });
    this.agentDir = options.agentDir ?? defaultAgentDir(options.env);
    this.hostModels = this.modelListIn(this.agentDir);
    this.background = new BackgroundRuns({ dataDir: options.dataDir, log: options.log });
    this.background.onBadgesChange((key) => this.backgroundChanged(key));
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
    const loggedOut = await checkLoggedIn({
      models: await this.piAi(),
      agentDir: this.agentDir,
      listedByHost: () => this.listedByHost(),
    });
    if (loggedOut !== undefined && !(await this.aProjectHasModels())) return loggedOut;
    try {
      const hosts = await this.hosts();
      await hosts.acquire("shared", HEALTH_PROBE_KEY);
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

  async models({ folder }: { readonly folder?: string } = {}): Promise<
    Result<HarnessModels, StartFailure>
  > {
    const listed = await this.listedByHost(folder);
    if (listed !== undefined) return ok(await withPiDefault(listed.models, this.agentDir));
    return listPiModels({ models: await this.piAi(), agentDir: this.agentDir });
  }

  /**
   * `detected` with how much of each extension works, from the sessions running hosts have open.
   * Starts no host and loads nothing.
   */
  async withExtensionSupport(detected: readonly DetectedExtension[]): Promise<DetectedExtension[]> {
    const hosts = (await this.hosts()).list();
    const reports = await Promise.all(
      hosts.map(({ connection }) =>
        connection
          .request("extensions.support", {}, { signal: AbortSignal.timeout(SUPPORT_TIMEOUT_MS) })
          // A host from before the request, or one that is stopping: its extensions stay unknown.
          .catch(() => ({ extensions: [] })),
      ),
    );
    return withSupport(
      detected,
      reports.flatMap(({ extensions }) => extensions),
    );
  }

  /** Undefined when no host answered yet, and in a test that brings its own models. */
  private async listedByHost(folder?: string) {
    if (this.options.models !== undefined) return undefined;
    if (folder === undefined) return this.hostModels.get();
    let list = this.folderModels.get(folder);
    if (list === undefined) {
      list = this.modelListIn(folder);
      this.folderModels.set(folder, list);
    }
    return list.get();
  }

  /** Whether a project folder asked for before has models, so its extension holds the login. */
  private async aProjectHasModels(): Promise<boolean> {
    const lists = await Promise.all([...this.folderModels.values()].map((list) => list.get()));
    return lists.some((listed) => listed !== undefined && listed.models.length > 0);
  }

  private modelListIn(folder: string): HostModelList {
    return new HostModelList({
      read: () => this.readHostModels(folder),
      inputs: async () => {
        const stamps = [await agentDirStamp(this.agentDir)];
        if (folder !== this.agentDir) stamps.push(await agentDirStamp(join(folder, ".pi")));
        return [JSON.stringify(this.denyIn(folder)), ...stamps].join("\n");
      },
      log: this.options.log,
    });
  }

  /**
   * The models of a session in `folder`. In pi's agent dir only the user's own extensions and
   * packages load, and no project's. A host from before `models.forFolder` rejects.
   */
  private async readHostModels(folder: string) {
    const slot = `pi-model-list-${randomUUID()}`;
    const hosts = await this.hosts();
    const { connection } = await hosts.acquire("shared", slot);
    try {
      const { models, warnings } = await connection.request("models.forFolder", {
        cwd: folder,
        deny: this.denyIn(folder),
      });
      for (const warning of warnings) this.options.log.warn({ warning }, "pi model list warning");
      return models.map(hostModelOption);
    } finally {
      hosts.releaseSession(slot);
    }
  }

  private denyIn(folder: string): DenyEntry[] {
    return this.denyWith("shared", this.options.switches?.(folder).extensions);
  }

  /**
   * The extensions a session leaves out: its deny list, and those switched off. One with a host of
   * its own can load what breaks when sessions share a process.
   */
  private denyWith(process: SessionProcess, extensions: Switches = {}): DenyEntry[] {
    return [...this.denyList(process), ...switchedOff(extensions)];
  }

  /** The deny list a session starts from, before the user's switches. */
  denyList(process: SessionProcess): DenyEntry[] {
    const saved = this.options.denyLists?.() ?? {};
    const own = process === "own";
    const list = (own ? saved.interactive : saved.tree)?.map(({ extension, reason }) => ({
      name: extension,
      reason,
    }));
    return [
      ...(list ?? (own ? TERMINAL_DENY_LIST : NODE_DENY_LIST)),
      ...(own ? REPLACED_DENY_LIST : []),
    ];
  }

  async start(request: StartRequest): Promise<Result<SessionId, StartFailure>> {
    const key = `pi-${randomUUID()}`;
    await this.savePrompt(key, request.systemPrompt);
    const live = newLive({
      ref: { key, file: "", cwd: request.cwd },
      cwd: request.cwd,
      systemPrompt: request.systemPrompt,
      tools: request.tools,
      guard: request.guard,
      process: request.process,
    });
    return this.openNew(live, {
      cwd: request.cwd,
      sessionDir: join(this.options.dataDir, "sessions"),
      ...(request.model === undefined
        ? {}
        : { model: { provider: request.model.provider, modelId: request.model.id } }),
    });
  }

  /** What pi saved for `cwd` in its own folder, where `pi` in a terminal saves too. */
  private async listSaved(cwd: string) {
    const hosts = await this.hosts();
    // Any host can list. The key only reserves it for the call.
    const key = `pi-saved:${randomUUID()}`;
    const host = await hosts.acquire("shared", key);
    try {
      return (await host.connection.request("sessions.list", { cwd })).sessions;
    } finally {
      hosts.releaseSession(key);
    }
  }

  private async savedSessions({ cwd }: { readonly cwd: string }): Promise<SavedSession[]> {
    return (await this.listSaved(cwd)).map((saved) => {
      const key = keyOfSaved(saved.file);
      const isOurs = this.sessions.get(key)?.open !== undefined;
      return {
        savedId: basename(saved.file),
        sessionId: encodeSessionId({ key, file: saved.file, cwd }),
        ...(saved.name === undefined ? {} : { name: saved.name }),
        firstMessage: saved.firstMessage,
        messageCount: saved.messageCount,
        modifiedAt: Date.parse(saved.modifiedAt),
        isBusy: saved.busy !== undefined && !isOurs,
      };
    });
  }

  private async resume(request: ResumeRequest): Promise<Result<ResumedSession, ResumeFailure>> {
    const { cwd, systemPrompt, tools, guard, process: placement, savedId } = request;
    // Only a file pi lists counts, so no path in an id reaches the disk. Nor does a link out of
    // the folder.
    const file = (await this.listSaved(cwd)).find((each) => basename(each.file) === savedId)?.file;
    if (file === undefined) return err({ kind: "unknown_saved" });
    const [real, folder] = await Promise.all([realpath(file), realpath(dirname(file))]);
    if (real !== join(folder, savedId)) return err({ kind: "unknown_saved" });
    const ref = { key: keyOfSaved(file), file, cwd };
    return this.sessionLock(ref.key, async () => {
      if (!this.sessions.has(ref.key)) {
        await this.savePrompt(ref.key, systemPrompt);
        const live = newLive({ ref, cwd, systemPrompt, tools, guard, process: placement });
        this.sessions.set(ref.key, live);
      }
      const { entries } = await readSessionFile(file);
      return ok({ sessionId: encodeSessionId(ref), ...settingsFromEntries(entries) });
    });
  }

  /**
   * Canopy made the file (`start` in the shared folder, `fork` in one named after the key), so no `pi` in a
   * terminal has it open.
   */
  private isOwnFile({ key, file }: PiSessionRef): boolean {
    const sessionsDir = join(this.options.dataDir, "sessions");
    return [sessionsDir, join(sessionsDir, key)].includes(dirname(file));
  }

  /** Only reads the source's file, so the source needs no host. */
  private async fork(request: ForkRequest): Promise<Result<SessionId, ForkFailure>> {
    const source = this.known(request.sessionId);
    if (source === undefined) return err(UNKNOWN_SESSION);
    if (source.mapper?.turnId !== undefined) return err(SESSION_BUSY);
    const { entries } = await readSessionFile(source.ref.file);
    const path = forkPath({ entries, at: request.at });
    if (path === undefined) return err({ kind: "unknown_entry" });

    const key = `pi-${randomUUID()}`;
    const cwd = request.cwd ?? source.cwd;
    const systemPrompt = request.systemPrompt ?? source.systemPrompt;
    const tools = request.tools ?? source.tools;
    await this.savePrompt(key, systemPrompt);
    const leaf = path.at(-1);
    return this.openNew(
      newLive({
        ref: { key, file: "", cwd },
        cwd,
        systemPrompt,
        tools,
        guard: request.guard,
        process: request.process,
      }),
      {
        cwd,
        // A folder of its own: the host reopens the fork of this source it finds in `sessionDir`.
        sessionDir: join(this.options.dataDir, "sessions", key),
        // pi writes the file at the first reply; before that there is nothing to copy.
        ...(leaf === undefined
          ? {}
          : {
              forkFrom: source.ref.file,
              forkLeaf: leaf.entry.id,
              // Keeps the prompt cache; another prompt or tool list misses it anyway.
              reuseSessionId:
                systemPrompt === source.systemPrompt &&
                isDeepStrictEqual(tools.map(toDescriptor), source.tools.map(toDescriptor)),
            }),
      },
      path,
    );
  }

  async attach(request: AttachRequest): Promise<Result<void, UnknownSession>> {
    const ref = decodeSessionId(request.sessionId);
    if (ref === undefined) return err(UNKNOWN_SESSION);
    const known = this.sessions.get(ref.key);
    if (known !== undefined) {
      known.tools = request.tools;
      known.process = request.process;
      await this.replaceGuard(known, request.guard);
      return ok(undefined);
    }
    const systemPrompt = await this.loadPrompt(ref.key);
    if (systemPrompt === undefined) return err(UNKNOWN_SESSION);
    const { tools, guard, process: placement } = request;
    const cwd = guard.folder;
    const live = newLive({ ref, cwd, systemPrompt, tools, guard, process: placement });
    // One no host holds stays asleep: the first call that needs a process opens it.
    if ((await this.hosts()).hostFor(ref.key) !== undefined) {
      try {
        await this.reopen(live);
      } catch (error) {
        this.options.log.warn({ err: error, key: ref.key }, "pi session did not reattach");
        return err(UNKNOWN_SESSION);
      }
    }
    this.sessions.set(ref.key, live);
    return ok(undefined);
  }

  async isHeld(args: { readonly sessionId: SessionId }): Promise<boolean> {
    const ref = decodeSessionId(args.sessionId);
    return ref !== undefined && (await this.hosts()).hostFor(ref.key) !== undefined;
  }

  async sleep(args: {
    readonly sessionId: SessionId;
  }): Promise<Result<void, UnknownSession | SessionBusy>> {
    const live = this.known(args.sessionId);
    if (live === undefined) return err(UNKNOWN_SESSION);
    return this.sessionLock(live.ref.key, async () => {
      if (live.open === undefined) return ok(undefined);
      const runs = await this.background.liveRuns(live.ref.key);
      if (runs.length > 0 || this.isInUse(live)) return err(SESSION_BUSY);
      // Nothing is awaited between the check and this: a call from here on sees the session closed,
      // and its reopen waits for the lock.
      live.open?.unregister();
      live.open = undefined;
      live.mapper = undefined;
      this.dropCommands(live);
      await this.closeOnHost(live.ref.key, undefined);
      this.setStatus(live, "closed");
      return ok(undefined);
    });
  }

  async discard(args: { readonly sessionId: SessionId }): Promise<Result<void, UnknownSession>> {
    const ref = decodeSessionId(args.sessionId);
    if (ref === undefined || !NEW_KEY.test(ref.key)) return err(UNKNOWN_SESSION);
    const { key, file } = ref;
    return this.sessionLock(key, async () => {
      if ((await this.loadPrompt(key)) === undefined) return err(UNKNOWN_SESSION);
      const live = this.sessions.get(key);
      await this.closeOnHost(key, live);
      if (live !== undefined) this.forget(live);
      await this.turnWrites.get(key);
      this.turnWrites.delete(key);
      if (this.isOwnFile(ref)) await rm(file, { force: true });
      const promptsDir = join(this.options.dataDir, "prompts");
      await rm(join(promptsDir, `${key}.turn.json`), { force: true });
      // Last: the prompt makes the session known, so a discard that failed can run again.
      await rm(join(promptsDir, `${key}.md`), { force: true });
      return ok(undefined);
    });
  }

  async deliver(delivery: Delivery): Promise<Result<DeliveryOutcome, UnknownSession>> {
    await this.closeOutdated(delivery.sessionId);
    return this.whileOpen(delivery.sessionId, (live, connection) =>
      this.deliverTo(live, connection, delivery),
    );
  }

  /**
   * Closes an idle session that has an older server's tools or runs older host code, so the next
   * call opens it with today's. One that works stays as it is until it is idle.
   */
  private async closeOutdated(sessionId: SessionId): Promise<void> {
    const open = this.known(sessionId)?.open;
    if (open === undefined || !(open.isTakenOver || open.host.draining)) return;
    await this.sleep({ sessionId });
  }

  private async deliverTo(
    live: LiveSession,
    connection: HostConnection,
    delivery: Delivery,
  ): Promise<Result<DeliveryOutcome, UnknownSession>> {
    const { found } = await connection.request("session.hasRequest", {
      sessionKey: live.ref.key,
      requestId: delivery.requestId,
    });
    if (found) return ok({ kind: "duplicate" });
    // The compaction a restart left running too: the reopen took it back from the host.
    if (live.compaction !== undefined && live.mapper?.turnId === undefined) {
      await live.compaction.ended.promise;
      return this.deliver(delivery);
    }
    const message = toMessage(delivery);
    const { mapper } = live;
    if (mapper === undefined) return err(UNKNOWN_SESSION);
    const running = mapper.turnId;
    if (running !== undefined && delivery.onlyWhenFree === true) return ok({ kind: "busy" });
    if (running !== undefined && delivery.whenBusy !== "interrupt") {
      // Noted first: pi's user entry can arrive before the prompt's answer.
      mapper.expect({
        requestId: delivery.requestId,
        text: message.text,
        whenBusy: delivery.whenBusy,
      });
      const sent = await this.promptOrCommand({
        live,
        mapper,
        message: { ...message, whenBusy: delivery.whenBusy },
        requestId: delivery.requestId,
        onLateFailure: () => mapper.forget(delivery.requestId),
      });
      if (sent === "handled") return ok({ kind: "handled" });
      return ok(
        delivery.whenBusy === "steer" ? { kind: "steered", turnId: running } : { kind: "queued" },
      );
    }
    if (running !== undefined) await this.stopRun(live, connection);
    const turnId = TurnIdSchema.parse(`turn-${randomUUID()}`);
    const starting = { turnId, requestId: delivery.requestId, text: message.text };
    if (isCommandText(message.text)) mapper.beginCommand(starting);
    else mapper.begin(starting);
    const failed = (error: unknown): void => {
      mapper.forget(delivery.requestId);
      mapper.failStart(messageOf(error));
    };
    try {
      const sent = await this.promptOrCommand({
        live,
        mapper,
        message,
        requestId: delivery.requestId,
        onLateFailure: failed,
      });
      if (sent === "handled") return ok({ kind: "handled" });
    } catch (error) {
      failed(error);
      throw error;
    }
    mapper.openCommand();
    return ok({ kind: "started", turnId });

    function toMessage(d: Delivery): HostRequest<"session.prompt"> {
      const text = d.parts.flatMap((part) => (part.type === "text" ? [part.markdown] : []));
      const images = d.parts.flatMap((part) =>
        part.type === "image" ? [{ mimeType: part.mimeType, data: part.data }] : [],
      );
      return {
        sessionKey: live.ref.key,
        requestId: d.requestId,
        text: text.join("\n\n"),
        ...(images.length === 0 ? {} : { images }),
      };
    }
  }

  async abort(args: { readonly sessionId: SessionId }): Promise<Result<void, UnknownSession>> {
    const known = this.known(args.sessionId);
    // Asleep: nothing runs, and stopping nothing must not start a host.
    if (known !== undefined && (await this.isAsleep(known))) return ok(undefined);
    return this.whileOpen(args.sessionId, async (live, connection) => {
      live.mapper?.openCommand();
      if (live.mapper?.turnId !== undefined) await this.stopRun(live, connection);
      const { compaction } = live;
      if (compaction === undefined) return ok(undefined);
      // Before pi says it started, there is nothing in pi to stop yet.
      await compaction.started.promise;
      if (live.compaction === compaction) {
        await connection.request("session.abort", { sessionKey: live.ref.key });
        await compaction.ended.promise;
      }
      return ok(undefined);
    });
  }

  async activity(args: {
    readonly sessionId: SessionId;
  }): Promise<Result<SessionActivity, UnknownSession>> {
    const live = this.known(args.sessionId);
    if (live === undefined) return err(UNKNOWN_SESSION);
    const turnId = live.mapper?.turnId;
    if (turnId !== undefined) {
      return ok({ kind: "running", turnId, ...(live.isQueued ? { isQueued: true } : {}) });
    }
    if (live.compaction !== undefined) return ok({ kind: "compacting" });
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
      transcriptFromEntries({
        entries: contents.entries,
        cwd: contents.header?.cwd ?? cwd,
        isRunning: (callId) => live?.mapper?.isRunning(callId) ?? false,
      }),
    );
  }

  async oneShot(request: OneShotRequest): Promise<OneShotResult> {
    return runOneShot({
      models: await this.piAi(),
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
    const { listener } = args;
    live.listeners.add(listener);
    // A dialog or approval that outlived a server restart can come before anyone subscribes.
    const open = [...live.asks.values()];
    const approvals = live.approvals.waiting();
    queueMicrotask(() => {
      for (const event of approvals) {
        if (live.listeners.has(listener) && live.approvals.has(event.call.id)) listener(event);
      }
      for (const { event } of open) {
        if (live.listeners.has(listener) && live.asks.has(event.askId)) listener(event);
      }
    });
    return ok(() => live.listeners.delete(listener));
  }

  /** Closes every session's socket; hosts keep the sessions for the next start (a restart). */
  detach(): void {
    this.dropSessions();
    this.background.dispose();
    this.manager.detach();
  }

  /** Stops every host: uninstall, tests. */
  async shutdown(): Promise<void> {
    this.dropSessions();
    this.background.dispose();
    await this.manager.shutdownAll({ graceful: false });
  }

  // Sessions.

  private dropSessions(): void {
    for (const live of this.sessions.values()) {
      live.open?.unregister();
      // Nothing reports its end from here on; a delivery that waits for it must not hang a stop.
      live.compaction?.started.resolve();
      live.compaction?.ended.resolve();
      live.compaction = undefined;
    }
    this.sessions.clear();
  }

  private async piAi(): Promise<Pick<Models, "getAvailable" | "getModel" | "completeSimple">> {
    return (
      this.options.models ??
      (await loadPiModels({ agentDir: this.agentDir, env: this.options.env ?? process.env }))
    );
  }

  /** The hosts of the data folder: only one manager may own them. */
  hosts(): Promise<HostManager> {
    this.started ??= this.manager.start();
    return this.started.then(() => this.manager);
  }

  async commandAges({ sessionId }: { readonly sessionId: SessionId }): Promise<readonly number[]> {
    const live = this.known(sessionId);
    if (live?.open === undefined) return [];
    try {
      const { commands = [] } = await live.open.host.connection.request("session.replay", {
        sessionKey: live.ref.key,
        sinceSeq: Number.MAX_SAFE_INTEGER,
      });
      return commands.map(({ ageMs }) => ageMs);
    } catch {
      // The host went away, and its commands with it.
      return [];
    }
  }

  commandStarts({ sessionId }: { readonly sessionId: SessionId }): readonly number[] {
    return this.known(sessionId)?.commandStarts ?? [];
  }

  async endCommands({ sessionId }: { readonly sessionId: SessionId }): Promise<void> {
    const live = this.known(sessionId);
    if (live?.open === undefined) return;
    const { key: sessionKey } = live.ref;
    try {
      await live.open.host.connection.request("session.endCommands", { sessionKey });
    } catch (error) {
      this.options.log.warn({ err: error, key: sessionKey }, "a session's commands did not end");
    }
  }

  private known(sessionId: SessionId): LiveSession | undefined {
    const ref = decodeSessionId(sessionId);
    return ref === undefined ? undefined : this.sessions.get(ref.key);
  }

  /** The key of a session this harness started, attached or not. */
  private async keyOf(sessionId: SessionId): Promise<string | undefined> {
    const key = decodeSessionId(sessionId)?.key;
    if (key === undefined || this.sessions.has(key)) return key;
    return (await this.loadPrompt(key)) === undefined ? undefined : key;
  }

  /** No host has the session, and nothing is opening it. */
  private async isAsleep(live: LiveSession): Promise<boolean> {
    if (live.open !== undefined || live.uses > 0) return false;
    return (await this.hosts()).hostFor(live.ref.key) === undefined;
  }

  private isInUse(live: LiveSession): boolean {
    return (
      live.uses > 0 ||
      live.mapper?.turnId !== undefined ||
      live.compaction !== undefined ||
      live.asks.size > 0 ||
      live.approvals.waiting().length > 0
    );
  }

  /**
   * Runs `task` with the session open: reopened if it sleeps or its host went away. It stays open
   * until `task` ends, unless the host is lost.
   */
  private async whileOpen<T, E>(
    sessionId: SessionId,
    task: (live: LiveSession, connection: HostConnection) => Promise<Result<T, E>>,
  ): Promise<Result<T, E | UnknownSession>> {
    const live = this.known(sessionId);
    if (live === undefined) return err(UNKNOWN_SESSION);
    live.uses += 1;
    try {
      if (live.open === undefined) await this.reopen(live);
      const { open } = live;
      return open === undefined ? err(UNKNOWN_SESSION) : await task(live, open.host.connection);
    } finally {
      live.uses -= 1;
    }
  }

  /** Takes the session back from the host that holds it, else resumes its file on a new host. */
  private reopen(live: LiveSession): Promise<void> {
    return this.sessionLock(live.ref.key, async () => {
      if (live.open !== undefined) return;
      const hosts = await this.hosts();
      const holder = hosts.hostFor(live.ref.key);
      if (holder === undefined) {
        const { entries } = await readSessionFile(live.ref.file);
        const { cwd } = live;
        const { file } = live.ref;
        const checkTerminalPi = !this.isOwnFile(live.ref);
        await this.open(live, { cwd, file, checkTerminalPi }, entries);
        return;
      }
      const saved = await readSessionFile(live.ref.file);
      const adopted = createDeferred<void>();
      live.adopting = adopted.promise;
      live.open = {
        host: holder,
        unregister: this.register(live, saved.entries),
        isTakenOver: true,
      };
      try {
        await this.adopt(live, holder);
      } finally {
        live.adopting = undefined;
        adopted.resolve();
      }
    });
  }

  /** Learns from the host what the session does now: its run, compaction, children and dialogs. */
  private async adopt(live: LiveSession, holder: HostClient): Promise<void> {
    // First: the host still checks calls against the guard of the server before this one.
    await this.sendGuard(live, holder);
    const { compactionsEnded, latestCommands } = live;
    const now = await holder.connection.request("session.replay", {
      sessionKey: live.ref.key,
      sinceSeq: Number.MAX_SAFE_INTEGER,
    });
    // Its end can arrive before this answer is read.
    if (now.compacting === true && live.compactionsEnded === compactionsEnded) {
      this.beginCompaction(live).started.resolve();
    }
    // The run folders of a child that outlived the server are noted again.
    if (now.children !== undefined) await this.background.children(live.ref.key, now.children);
    const dialogs = now.dialogs ?? [];
    if (now.status !== undefined && now.status !== "closed") {
      // A run that outlived the server keeps the turn id `deliver` returned (F52). One that waits
      // for a dialog reports `waiting`.
      const turn = await this.loadTurn(live.ref.key);
      const isRunning = now.status === "running" || dialogs.length > 0;
      if (isRunning && turn !== undefined) live.mapper?.adopt(turn);
      this.setStatus(live, now.status);
    }
    // An older host never says that a command ended, so its commands do not show. A change can
    // arrive before this answer is read.
    if (now.announcesCommands === true && live.latestCommands === latestCommands) {
      this.setCommands(
        live,
        (now.commands ?? []).map(({ ageMs }) => ageMs),
      );
    }
    for (const dialog of dialogs) {
      if (!this.raiseAsk(live, dialog)) this.refuseDialog(live, dialog.dialogId);
    }
  }

  /** An open or reopen of the session that runs now sends the old guard, so this waits for it. */
  private replaceGuard(live: LiveSession, guard: SessionGuard): Promise<void> {
    return this.sessionLock(live.ref.key, async () => {
      // An open session stays in the folder it opened in.
      if (live.open === undefined) live.cwd = guard.folder;
      if (isDeepStrictEqual(live.guard, guard)) return;
      const previous = live.guard;
      live.guard = guard;
      if (live.open === undefined) return;
      try {
        await this.sendGuard(live, live.open.host);
      } catch (error) {
        // A lost host drops the session, and its next open carries the new guard.
        if (isLostConnection(error)) return;
        live.guard = previous;
        throw error;
      }
    });
  }

  private async sendGuard(live: LiveSession, host: HostClient): Promise<void> {
    await host.connection.request("session.setPolicy", {
      sessionKey: live.ref.key,
      policy: this.policyOf(live),
    });
  }

  private policyOf(live: LiveSession) {
    return nodePolicy({
      guard: live.guard,
      cwd: live.cwd,
      agentDir: this.agentDir,
      homeDir: (this.options.env ?? process.env)["HOME"] ?? homedir(),
      protectedPaths: this.options.protectedPaths ?? [],
      runtimeDir: snapshotsDir(this.options.dataDir),
    });
  }

  /** Ends the session on the host that holds it, if one does. A host that fails is only logged. */
  private async closeOnHost(key: string, live: LiveSession | undefined): Promise<void> {
    try {
      const hosts = await this.hosts();
      const host = hosts.hostFor(key);
      if (host === undefined) return;
      try {
        if (live?.mapper?.turnId !== undefined) await this.stopRun(live, host.connection);
        await host.connection.request("session.close", {
          sessionKey: key,
          requestId: randomUUID(),
        });
      } finally {
        hosts.releaseSession(key);
      }
    } catch (error) {
      this.options.log.warn({ err: error, key }, "pi session did not close on its host");
    }
  }

  /** Drops a session that is closed for good, and ends what still waits for it. */
  private forget(live: LiveSession): void {
    this.sessions.delete(live.ref.key);
    live.open?.unregister();
    live.open = undefined;
    live.asks.clear();
    live.approvals.denyAll("The session was discarded.");
    live.mapper?.failStart("The session was discarded.");
    live.mapper = undefined;
    this.dropCommands(live);
    this.setStatus(live, "closed");
    this.endCompaction(live);
    live.listeners.clear();
  }

  /** Opens a session no one has the id of yet: a start or a fork. */
  private async openNew(
    live: LiveSession,
    source: OpenSource,
    entries: readonly OrdinalEntry[] = [],
  ): Promise<Result<SessionId, StartFailure>> {
    try {
      const file = await this.open(live, source, entries);
      live.ref = { ...live.ref, file };
      this.sessions.set(live.ref.key, live);
      return ok(encodeSessionId(live.ref));
    } catch (error) {
      this.options.log.warn({ err: error, cwd: source.cwd }, "pi session did not start");
      return err({
        kind: "unavailable",
        reason: `pi could not open a session: ${messageOf(error)}`,
        fixHint: `Check the host log in ${this.options.logsDir}.`,
      });
    }
  }

  /**
   * Opens a new host session for `live` and returns its file. `entries` are the ones the file
   * holds when it opens.
   */
  private async open(
    live: LiveSession,
    source: OpenSource,
    entries: readonly OrdinalEntry[],
  ): Promise<string> {
    const hosts = await this.hosts();
    const switches = this.options.switches?.(source.cwd);
    const unregister = this.register(live, entries);
    try {
      const host = await hosts.acquire(live.process, live.ref.key);
      const opened = await this.hostLock(host.hostId, () =>
        host.connection.request("session.open", {
          sessionKey: live.ref.key,
          requestId: randomUUID(),
          role: "node",
          ...source,
          canopyTools: live.tools.map(toDescriptor),
          policy: this.policyOf(live),
          deny: this.denyWith(live.process, switches?.extensions),
          ...(switches === undefined
            ? {}
            : { skills: { modes: { ...switches.skills }, otherwise: DEFAULT_SKILL_MODE } }),
        }),
      ).catch((error: unknown) => {
        hosts.releaseSession(live.ref.key);
        throw heldElsewhere(error) ?? error;
      });
      for (const warning of opened.warnings) {
        this.options.log.warn({ key: live.ref.key, warning }, "pi session warning");
      }
      live.open = { host, unregister, isTakenOver: false };
      this.setStatus(live, "idle");
      return opened.file;
    } catch (error) {
      unregister();
      throw error;
    }
  }

  private register(live: LiveSession, entries: readonly OrdinalEntry[]): () => void {
    const mapper = new PiEventMapper({
      sessionId: () => encodeSessionId(live.ref),
      cwd: live.cwd,
      entries,
      emit: (event) => {
        for (const listener of live.listeners) listener(event);
      },
      onTurn: (turn) => {
        if (turn === undefined) {
          this.dropAsks(live);
          live.approvals.denyAll("The run ended.");
          live.isQueued = false;
        }
        // The event of the turn's start or end has the status read again.
        this.showCommands(live);
        this.persistTurn(live.ref.key, turn);
        for (const wake of live.statusWaiters) wake();
      },
      onCompaction: (change) => {
        if (change === "started") {
          this.beginCompaction(live).started.resolve();
        } else {
          live.compactionsEnded += 1;
          this.endCompaction(live);
        }
      },
      isStopping: () => live.isStopping,
      warn: (fields, message) => this.options.log.warn({ key: live.ref.key, ...fields }, message),
    });
    live.mapper = mapper;
    return this.router.register(live.ref.key, {
      event: (event) => mapper.handle(event.event),
      status: (status) => this.setStatus(live, status),
      commands: (ages) => this.setCommands(live, ages),
      lost: (reason) => this.onLost(live, reason),
      dialog: (request, signal) => this.holdDialog(live, request, signal),
      tool: (request, signal) => runTool(live.tools, request, signal),
      hook: async (request, signal) => {
        if (request.hook === "before_agent_start") {
          return { systemPromptAppend: live.systemPrompt, messages: [] };
        }
        if (request.hook === "queue") this.setQueued(live, request.isWaiting);
        if (request.hook !== "approval") return { messages: [] };
        const decision = await this.holdCall(live, request, signal);
        return decision.kind === "approve"
          ? { approved: true, messages: [] }
          : { approved: false, blockReason: decision.reason, messages: [] };
      },
    });
  }

  private setStatus(live: LiveSession, status: SessionStatus): void {
    live.status = status;
    if (status !== "closed") live.mapper?.hostAlive();
    if (status === "idle") live.mapper?.hostIdle({ isStopped: live.isStopping });
    for (const wake of live.statusWaiters) wake();
  }

  private setQueued(live: LiveSession, isQueued: boolean): void {
    if (live.isQueued === isQueued) return;
    live.isQueued = isQueued;
    const sessionId = encodeSessionId(live.ref);
    for (const listener of live.listeners) listener({ type: "queueChanged", sessionId });
  }

  private setCommands(live: LiveSession, ages: readonly number[]): void {
    const now = Date.now();
    live.latestCommands = ages.map((age) => now - age);
    if (live.mapper?.turnId !== undefined) return this.showCommands(live);
    if (live.commandStarts.length === 0 && ages.length === 0) return;
    const show = () => {
      this.showCommands(live);
      this.emit(live, { type: "commandsChanged", sessionId: encodeSessionId(live.ref) });
    };
    clearTimeout(live.commandGrace);
    if (ages.length > 0) return show();
    live.commandGrace = setTimeout(show, COMMAND_GRACE_MS);
    live.commandGrace.unref();
  }

  private showCommands(live: LiveSession): void {
    clearTimeout(live.commandGrace);
    live.commandStarts = live.latestCommands;
  }

  /** The session is closed or its host is gone. True when that changes what shows. */
  private dropCommands(live: LiveSession): boolean {
    const hadCommands = live.commandStarts.length > 0;
    live.latestCommands = [];
    this.showCommands(live);
    return hadCommands;
  }

  private onLost(live: LiveSession, reason: HostLostReason): void {
    this.options.log.warn({ key: live.ref.key, reason }, "pi session's host went away");
    live.open?.unregister();
    live.open = undefined;
    live.asks.clear();
    live.approvals.denyAll("The pi host went away.");
    if (this.dropCommands(live)) {
      this.emit(live, { type: "commandsChanged", sessionId: encodeSessionId(live.ref) });
    }
    live.mapper?.hostLost(`The pi host went away (${reason}).`);
    live.mapper = undefined;
    this.setStatus(live, "closed");
    this.endCompaction(live);
  }

  // Tool calls the guard asks about.

  private async holdCall(
    live: LiveSession,
    request: ApprovalHook,
    signal: AbortSignal,
  ): Promise<ApprovalDecision> {
    await live.adopting;
    const readFolders =
      request.readFolders ?? (await oldHostReadFolders({ request, cwd: live.cwd }));
    const turnId = live.mapper?.turnId;
    if (turnId === undefined || live.isStopping) {
      return { kind: "deny", reason: `${request.reason}; no one can approve it now` };
    }
    const args = JsonObjectSchema.safeParse(request.input);
    const call = toolCallView({
      id: request.toolCallId,
      name: request.toolName,
      args: args.success ? args.data : {},
      cwd: live.cwd,
      pending: "running",
    });
    const event = {
      type: "approvalRequested",
      sessionId: encodeSessionId(live.ref),
      turnId,
      call: { ...call, status: "waiting" },
      reason: request.reason,
      ...(readFolders === undefined ? {} : { readFolders }),
    } as const;
    const decision = live.approvals.hold(event, signal);
    this.emit(live, event);
    return decision;
  }

  private async resolveApproval(args: {
    readonly sessionId: SessionId;
    readonly callId: string;
    readonly decision: ApprovalDecision;
  }): Promise<Result<void, PendingFailure>> {
    const live = this.known(args.sessionId);
    if (live === undefined) return err(UNKNOWN_SESSION);
    return live.approvals.resolve(args.callId, args.decision)
      ? ok(undefined)
      : err({ kind: "not_pending" });
  }

  // Extension dialogs, as asks.

  /**
   * Keeps the host's request open until the host ends the dialog. The answer goes the other way,
   * as `dialog.answer`: its reply says whether the dialog still waited, so an answer that comes too
   * late is never reported as taken.
   */
  private async holdDialog(
    live: LiveSession,
    dialog: DialogRequest,
    signal: AbortSignal,
  ): Promise<{ answer: null }> {
    await live.adopting;
    if (signal.aborted || !this.raiseAsk(live, dialog)) return { answer: null };
    await new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
    live.asks.delete(dialog.dialogId);
    return { answer: null };
  }

  /** Announces the dialog once. False when it cannot be an ask: an ask belongs to a turn. */
  private raiseAsk(live: LiveSession, dialog: DialogRequest): boolean {
    if (live.asks.has(dialog.dialogId)) return true;
    live.mapper?.openCommand();
    const turnId = live.mapper?.turnId;
    if (turnId === undefined || dialog.kind === "custom") {
      this.options.log.warn(
        { key: live.ref.key, kind: dialog.kind, title: dialog.title },
        "pi extension dialog refused: no turn runs",
      );
      return false;
    }
    const event = askOf({ dialog, sessionId: encodeSessionId(live.ref), turnId });
    live.asks.set(dialog.dialogId, { dialog, event });
    this.emit(live, event);
    return true;
  }

  /** The turn ended, so its cards go: a dialog nobody can answer must not keep pi waiting. */
  private dropAsks(live: LiveSession): void {
    for (const askId of live.asks.keys()) this.refuseDialog(live, askId);
    live.asks.clear();
  }

  private refuseDialog(live: LiveSession, dialogId: string): void {
    live.open?.host.connection
      .request("dialog.answer", { dialogId, answer: null })
      .catch((error: unknown) => {
        this.options.log.warn({ err: error, key: live.ref.key }, "pi dialog was not refused");
      });
  }

  /** Also for a session no one attached since a restart: its dialog still waits in the host. */
  private async answerAsk(args: {
    readonly sessionId: SessionId;
    readonly askId: AskId;
    readonly answer: string | null;
  }): Promise<Result<void, PendingFailure>> {
    const ref = decodeSessionId(args.sessionId);
    if (ref === undefined) return err(UNKNOWN_SESSION);
    const live = this.sessions.get(ref.key);
    const host = (await this.hosts()).hostFor(ref.key);
    if (host === undefined) return err(live ? { kind: "not_pending" } : UNKNOWN_SESSION);
    try {
      const dialog =
        live?.asks.get(args.askId)?.dialog ?? (await openDialog(host, ref.key, args.askId));
      if (dialog === undefined) return err({ kind: "not_pending" });
      const { delivered } = await host.connection.request("dialog.answer", {
        dialogId: dialog.dialogId,
        answer: dialogAnswer(dialog, args.answer),
      });
      live?.asks.delete(args.askId);
      return delivered ? ok(undefined) : err({ kind: "not_pending" });
    } catch (error) {
      if (isLostConnection(error)) return err({ kind: "not_pending" });
      throw error;
    }
  }

  private emit(live: LiveSession, event: HarnessEvent): void {
    for (const listener of live.listeners) listener(event);
  }

  /** The running compaction, or a new one: canopy's request and pi's event both report it. */
  private beginCompaction(live: LiveSession): Compaction {
    if (live.compaction !== undefined) return live.compaction;
    const compaction = {
      started: createDeferred<void>(),
      ended: createDeferred<void>(),
    };
    live.compaction = compaction;
    const sessionId = encodeSessionId(live.ref);
    for (const listener of live.listeners) listener({ type: "compactionStarted", sessionId });
    return compaction;
  }

  private endCompaction(live: LiveSession): void {
    const { compaction } = live;
    if (compaction === undefined) return;
    live.compaction = undefined;
    const sessionId = encodeSessionId(live.ref);
    for (const listener of live.listeners) listener({ type: "compactionEnded", sessionId });
    compaction.started.resolve();
    compaction.ended.resolve();
  }

  /**
   * Sends the prompt; one pi refuses because a compaction just began is sent again after it.
   * `handled`: an extension took it.
   */
  private async prompt(
    live: LiveSession,
    message: HostRequest<"session.prompt">,
  ): Promise<"handled" | "accepted"> {
    if (live.open === undefined) throw new Error("The pi host went away.");
    try {
      const answer = await live.open.host.connection.request("session.prompt", message);
      return answer.handled === true ? "handled" : "accepted";
    } catch (error) {
      if (live.compaction === undefined) throw error;
      await live.compaction.ended.promise;
      return this.prompt(live, message);
    }
  }

  /**
   * Like `prompt`, but a slash command is waited for only so long: pi answers when the command is
   * done, and it can wait for the user. One still busy counts as accepted.
   */
  private async promptOrCommand(args: {
    readonly live: LiveSession;
    readonly mapper: PiEventMapper;
    readonly message: HostRequest<"session.prompt">;
    readonly requestId: RequestId;
    /** The command failed after this answered. */
    readonly onLateFailure: (error: unknown) => void;
  }): Promise<"handled" | "accepted"> {
    const { live, mapper, message, requestId } = args;
    const sending = this.prompt(live, message).then((sent) => {
      if (sent === "handled") mapper.handled({ requestId, isStopped: live.isStopping });
      return sent;
    });
    if (!isCommandText(message.text)) return sending;
    let timer: NodeJS.Timeout | undefined;
    const slow = new Promise<"slow">((resolve) => {
      timer = setTimeout(() => resolve("slow"), SLOW_COMMAND_MS);
    });
    try {
      const first = await Promise.race([sending, slow]);
      if (first !== "slow") return first;
    } finally {
      clearTimeout(timer);
    }
    sending.catch((error: unknown) => {
      // `onLost` ends the turn of a host that went away. When this server stops, the turn goes on.
      if (isLostConnection(error)) return;
      this.options.log.warn({ key: live.ref.key, err: error }, "pi command failed");
      args.onLateFailure(error);
    });
    return "accepted";
  }

  /** Aborts the running pi run and waits until its turn ended. */
  private async stopRun(live: LiveSession, connection: HostConnection): Promise<void> {
    const ended = new Promise<void>((resolve) => {
      const check = () => {
        if (live.mapper?.turnId !== undefined) return;
        live.statusWaiters.delete(check);
        resolve();
      };
      live.statusWaiters.add(check);
    });
    live.isStopping = true;
    try {
      // Sent first, so the denied call does not let the run go on.
      const aborted = connection.request("session.abort", { sessionKey: live.ref.key });
      live.approvals.denyAll("The run was stopped.");
      await aborted;
      await ended;
    } finally {
      live.isStopping = false;
    }
  }

  private async setModel(args: {
    readonly sessionId: SessionId;
    readonly model: ModelRef | null;
  }): Promise<Result<void, UnknownSession>> {
    return this.whileOpen(args.sessionId, async (live, connection) => {
      const sessionKey = live.ref.key;
      if (args.model === null) {
        await this.toDefault(sessionKey, () =>
          connection.request("session.setModel", { sessionKey, model: null }),
        );
        return ok(undefined);
      }
      await connection.request("session.setModel", {
        sessionKey,
        model: { provider: args.model.provider, modelId: args.model.id },
      });
      return ok(undefined);
    });
  }

  /**
   * A host that refuses keeps the session as it is: pi has no default when it can use no model, and
   * a host from before defaults could be asked for does not know the request. A setting the user
   * cleared must not block the node's next turn.
   */
  private async toDefault(key: string, request: () => Promise<unknown>): Promise<void> {
    try {
      await request();
    } catch (error) {
      if (isLostConnection(error)) throw error;
      if (error instanceof ProtocolError && error.code === HOST_ERROR.unknownSession) throw error;
      this.options.log.warn({ key, err: error }, "pi has no default to go back to");
    }
  }

  private async setThinking(args: {
    readonly sessionId: SessionId;
    readonly level: ThinkingLevel | null;
  }): Promise<Result<void, UnknownSession>> {
    return this.whileOpen(args.sessionId, async (live, connection) => {
      const sessionKey = live.ref.key;
      if (args.level === null) {
        await this.toDefault(sessionKey, () =>
          connection.request("session.setThinking", { sessionKey, level: null }),
        );
        return ok(undefined);
      }
      const level = PiThinkingLevel.safeParse(args.level);
      if (!level.success) throw new Error(`pi has no thinking level "${args.level}"`);
      await connection.request("session.setThinking", { sessionKey, level: level.data });
      return ok(undefined);
    });
  }

  commands(args: {
    readonly sessionId: SessionId;
  }): Promise<Result<readonly SessionCommand[], UnknownSession>> {
    return this.whileOpen(args.sessionId, async (live, connection) => {
      const sessionKey = live.ref.key;
      const { commands } = await connection.request("session.commands", { sessionKey });
      return ok(commands);
    });
  }

  /**
   * pi cannot run a turn again from outside, so the session gets `prompt` as a message. pi leaves a
   * failed reply out of what the model sees, so the model goes on from what came before it.
   */
  private async retry(args: {
    readonly sessionId: SessionId;
    readonly requestId: RequestId;
    readonly prompt: string;
  }): Promise<Result<void, RetryFailure>> {
    const { sessionId, requestId, prompt } = args;
    const entries = await this.transcript({ sessionId });
    if (!entries.ok) return entries;
    if (!entries.value.some(({ kind }) => kind === "user")) {
      return err({ kind: "nothing_to_retry" });
    }
    const sent = await this.deliver({
      sessionId,
      requestId,
      parts: [{ type: "text", markdown: prompt }],
      whenBusy: "followUp",
      onlyWhenFree: true,
    });
    if (!sent.ok) return sent;
    return sent.value.kind === "busy" ? err(SESSION_BUSY) : ok(undefined);
  }

  private async compact(args: {
    readonly sessionId: SessionId;
    readonly requestId: RequestId;
    readonly instructions?: string;
  }): Promise<Result<void, CompactFailure>> {
    return this.whileOpen<void, CompactFailure>(args.sessionId, async (live, connection) => {
      const sessionKey = live.ref.key;
      // The host keeps one list of ids per session: a message with the same id is another request.
      const requestId = `compact:${args.requestId}`;
      const failed = (error: unknown) => {
        this.options.log.warn({ err: error, sessionKey }, "pi did not compact");
        return err({ kind: "compact_failed", reason: messageOf(error) } as const);
      };
      try {
        const { found } = await connection.request("session.hasRequest", { sessionKey, requestId });
        if (found) return ok(undefined);
      } catch (error) {
        return failed(error);
      }
      // pi would stop the running turn, or the running compaction, to compact.
      if (live.mapper?.turnId !== undefined || live.compaction !== undefined) {
        return err(SESSION_BUSY);
      }
      // From here, not from pi's event: a message sent right after must wait too.
      const compaction = this.beginCompaction(live);
      try {
        await connection.request("session.compact", {
          sessionKey,
          requestId,
          ...(args.instructions === undefined ? {} : { instructions: args.instructions }),
        });
        return ok(undefined);
      } catch (error) {
        return failed(error);
      } finally {
        if (live.compaction === compaction) this.endCompaction(live);
      }
    });
  }

  private async settingsView(): Promise<HarnessSettingsView> {
    const release = (this.options.resolveRelease ?? (() => resolveRelease(this.agentDir)))();
    const health = await this.health();
    const hosts = await this.hosts();
    return piSettingsView({
      installed: checkInstalled(release) === undefined,
      health,
      smallModel: this.options.smallModel?.(),
      denyLists: this.options.denyLists?.() ?? {},
      release: hosts.release(),
      hosts: hosts.list(),
    });
  }

  /** Busy, progress and idle events for the session's background runs, from the badge change. */
  private backgroundChanged(key: string): void {
    const live = this.sessions.get(key);
    if (live === undefined) return;
    live.backgroundSync = live.backgroundSync
      .then(async () => {
        const runs = await this.background.liveRuns(key);
        const sessionId = encodeSessionId(live.ref);
        const emit = (event: Parameters<HarnessEventListener>[0]) => {
          for (const listener of live.listeners) listener(event);
        };
        const now = new Set(runs.map((run) => run.runId));
        for (const runId of live.busyRuns) {
          if (now.has(runId)) continue;
          live.busyRuns.delete(runId);
          emit({ type: "backgroundIdle", sessionId, runId: BackgroundRunIdSchema.parse(runId) });
        }
        for (const run of runs) {
          const runId = BackgroundRunIdSchema.parse(run.runId);
          if (live.busyRuns.has(run.runId)) {
            emit({ type: "backgroundProgress", sessionId, runId });
            continue;
          }
          live.busyRuns.add(run.runId);
          emit({
            type: "backgroundBusy",
            sessionId,
            runId,
            kind: run.kind,
            label: run.label,
          });
        }
      })
      .catch((error: unknown) => {
        this.options.log.warn({ err: error, key }, "pi background runs did not read");
      });
  }

  /** Saves or clears the running turn beside the prompt (F52); writes apply in order. */
  private persistTurn(key: string, turn: z.infer<typeof SavedTurn> | undefined): void {
    const file = join(this.options.dataDir, "prompts", `${key}.turn.json`);
    const previous = this.turnWrites.get(key) ?? Promise.resolve();
    const next = previous
      .then(() =>
        turn === undefined ? rm(file, { force: true }) : writeFile(file, JSON.stringify(turn)),
      )
      .catch((error: unknown) => {
        this.options.log.warn({ err: error, key }, "pi turn id did not save");
      });
    this.turnWrites.set(key, next);
  }

  private async loadTurn(key: string): Promise<z.infer<typeof SavedTurn> | undefined> {
    await this.turnWrites.get(key);
    const text = await readFile(
      join(this.options.dataDir, "prompts", `${key}.turn.json`),
      "utf8",
    ).catch(() => undefined);
    if (text === undefined) return undefined;
    const parsed = SavedTurn.safeParse(parseJson(text));
    return parsed.success ? parsed.data : undefined;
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

function newLive(
  args: Pick<LiveSession, "ref" | "cwd" | "systemPrompt" | "tools" | "guard" | "process">,
): LiveSession {
  return {
    ...args,
    uses: 0,
    status: "idle",
    listeners: new Set(),
    statusWaiters: new Set(),
    mapper: undefined,
    busyRuns: new Set(),
    backgroundSync: Promise.resolve(),
    compaction: undefined,
    compactionsEnded: 0,
    asks: new Map(),
    approvals: new HeldApprovals(),
    isQueued: false,
    latestCommands: [],
    commandStarts: [],
    commandGrace: undefined,
    isStopping: false,
    adopting: undefined,
    open: undefined,
  };
}

/** The end of a command often starts a turn: until then the session still shows as waiting for it. */
const COMMAND_GRACE_MS = 1_000;

/** How long a delivery waits for a slash command before it counts as running. */
const SLOW_COMMAND_MS = 1_000;

/** The dialog as the host has it now; undefined when it no longer waits. */
async function openDialog(
  host: HostClient,
  sessionKey: string,
  askId: AskId,
): Promise<DialogRequest | undefined> {
  const { dialogs } = await host.connection.request("session.replay", {
    sessionKey,
    sinceSeq: Number.MAX_SAFE_INTEGER,
  });
  return dialogs?.find((dialog) => dialog.dialogId === askId);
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

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
