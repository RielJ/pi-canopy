import type { HarnessSettingsView } from "@pi-canopy/shared/settings/harness-settings";
import type { ModelOption } from "@pi-canopy/shared/settings/models";
import type { ModelRef } from "@pi-canopy/shared/threads/thread-requests";
import type {
  AssistantPart,
  ToolCallView,
  UserPart,
} from "@pi-canopy/shared/transcript/transcript-parts";
import { createDeferred } from "@/lib/deferred";
import type {
  AgentProfile,
  ApprovalDecision,
  CapabilityGrants,
  CapabilityOff,
  ForkFailure,
  ForkRequest,
  Grant,
  OptionalCapability,
  OptionalMethods,
} from "../port/capabilities";
import type { ScriptedStep, ScriptedTurn } from "../port/contract-fixture";
import type { HarnessEvent, HarnessEventListener, TurnCut, TurnOutcome } from "../port/events";
import type {
  AttachRequest,
  BackgroundRunRef,
  CanopyTool,
  CanopyToolResult,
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
  StartFailure,
  StartRequest,
} from "../port/harness";
import {
  AskIdSchema,
  BackgroundRunIdSchema,
  EntryKeySchema,
  ReplyIdSchema,
  SessionIdSchema,
  TurnIdSchema,
  type AskId,
  type BackgroundRunId,
  type EntryKey,
  type ReplyId,
  type RequestId,
  type SessionId,
  type TurnId,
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
import {
  createFakeStore,
  nextEntryKey,
  type FakeSessionRecord,
  type FakeStore,
} from "./fake-store";

/** Capabilities the fake can turn off, each with the reason the control shows. */
export type FakeOff = Partial<
  Readonly<Record<Exclude<OptionalCapability, "settingsPanel">, string>>
>;

export interface FakeHarnessOptions {
  /** Pass the store of an earlier fake to simulate a restart over the same sessions. */
  readonly store?: FakeStore;
  readonly off?: FakeOff;
  readonly health?: HealthReport;
  /** `false`: no small model, so `oneShot` fails with `no_small_model`. */
  readonly smallModel?: boolean;
  /** What `models` answers; default {@link FAKE_MODELS} with the first as the default. */
  readonly models?: Result<HarnessModels, StartFailure>;
  /** What `agentProfiles` answers; default none. */
  readonly agentProfiles?: readonly AgentProfile[];
  /** Turns the settings panel on with this view. */
  readonly settingsView?: () => Promise<HarnessSettingsView>;
}

export const FAKE_MODELS: readonly [ModelOption, ...ModelOption[]] = [
  {
    provider: "fake",
    id: "large",
    name: "Fake Large",
    shortName: "large",
    thinkingLevels: ["off", "low", "high"],
  },
  { provider: "fake", id: "small", name: "Fake Small", shortName: "small", thinkingLevels: [] },
];

/** The settings panel view is per harness (`HarnessSettingsView`), and the fake has none. */
const NO_SETTINGS_PANEL: CapabilityOff = {
  on: false,
  reason: "The fake harness has no settings panel.",
};

type ApprovalStep = Extract<ScriptedStep, { kind: "requireApproval" }>;

const UNSCRIPTED_TURN: ScriptedTurn = {
  steps: [{ kind: "text", text: "(no scripted turn)" }],
  usage: null,
};

type Waiting =
  | { readonly kind: "hold"; readonly resume: () => void }
  | {
      readonly kind: "ask";
      readonly askId: AskId;
      readonly event: HarnessEvent;
      readonly resume: (answer: string) => void;
    }
  | {
      readonly kind: "approval";
      readonly callId: string;
      readonly resume: (decision: ApprovalDecision) => void;
    };

interface RunningTurn {
  readonly turnId: TurnId;
  readonly controller: AbortController;
  /** Set by `cut`: how the turn ends instead of `aborted`. */
  cut?: TurnCut;
  readonly steers: Delivery[];
  waiting: Waiting | null;
  done: Promise<void>;
}

interface Compaction {
  readonly done: Promise<"saved" | "aborted">;
  readonly resolve: (outcome: "saved" | "aborted") => void;
}

interface LiveSession {
  readonly record: FakeSessionRecord;
  isAsleep: boolean;
  tools: readonly CanopyTool[];
  readonly listeners: Set<HarnessEventListener>;
  turn: RunningTurn | null;
  compaction: Compaction | null;
  readonly followUps: Delivery[];
  readonly background: Map<BackgroundRunId, BackgroundRunRef>;
  commandAges: readonly number[];
  commandStarts: readonly number[];
}

/** The assistant entry a turn is writing; a steer closes it so the reply lands after the steer. */
interface OpenReply {
  readonly replyId: ReplyId;
  readonly key: EntryKey;
  readonly index: number;
  readonly parts: AssistantPart[];
}

/** What a step uses to put parts into the reply it is playing; `open` starts the reply if needed. */
interface ReplyWriter {
  readonly open: () => OpenReply;
  readonly write: (part: AssistantPart, at?: number) => number;
}

/**
 * An in-memory harness that plays scripted turns. Deterministic: it waits only on microtasks and on
 * the test (`release`, `answerAsk`, `resolveApproval`, `finishBackground`). No timers, no network.
 */
export class FakeHarness implements Harness {
  readonly id = "pi" as const;
  readonly capabilities: CapabilityGrants;
  readonly store: FakeStore;
  private readonly live = new Map<SessionId, LiveSession>();
  private readonly healthReport: HealthReport;
  private readonly smallModel: boolean;
  private readonly modelList: Result<HarnessModels, StartFailure>;
  private clock = 1_700_000_000_000;
  private isNextCompactionHeld = false;

  constructor(options: FakeHarnessOptions = {}) {
    this.store = options.store ?? createFakeStore();
    this.healthReport = options.health ?? { kind: "available" };
    this.smallModel = options.smallModel ?? true;
    const [{ provider, id }] = FAKE_MODELS;
    this.modelList = options.models ?? ok({ models: FAKE_MODELS, defaultModel: { provider, id } });
    const off = options.off ?? {};
    const grant = <C extends Exclude<OptionalCapability, "settingsPanel">>(
      capability: C,
      methods: OptionalMethods[C],
    ): Grant<C> => {
      const reason = off[capability];
      return reason === undefined ? { on: true, ...methods } : { on: false, reason };
    };
    this.capabilities = {
      abort: { on: true },
      steer: { on: true },
      followUp: { on: true },
      fork: grant("fork", { fork: (args) => this.fork(args) }),
      setModel: grant("setModel", {
        setModel: async ({ sessionId, model }) =>
          this.update(sessionId, (record) => (record.model = model)),
      }),
      setThinking: grant("setThinking", {
        setThinking: async ({ sessionId, level }) =>
          this.update(sessionId, (record) => (record.thinking = level)),
      }),
      compact: grant("compact", { compact: (args) => this.compact(args) }),
      retry: grant("retry", { retry: (args) => this.retry(args) }),
      terminal: grant("terminal", {
        savedSessions: (args) => this.savedSessions(args),
        resume: (args) => this.resume(args),
      }),
      backgroundWork: grant("backgroundWork", {
        backgroundRuns: async ({ sessionId }) => {
          const record = this.store.sessions.get(sessionId);
          return record ? ok([...record.backgroundRuns]) : err(UNKNOWN_SESSION);
        },
        backgroundMemberFile: async ({ sessionId, runId, key, file }) => {
          const record = this.store.sessions.get(sessionId);
          if (!record) return err(UNKNOWN_SESSION);
          const run = record.backgroundRuns.find((each) => each.runId === runId);
          const member = run?.members.find((each) => each.key === key);
          if (!run || !member) return err({ kind: "unknown_member" });
          if (file === "prompt") return ok({ text: run.task, truncated: false });
          return ok(
            member.hasOutput ? { text: "(output)", truncated: false } : { truncated: false },
          );
        },
        backgroundMemberTranscript: async ({ sessionId, runId, key }) => {
          const record = this.store.sessions.get(sessionId);
          if (!record) return err(UNKNOWN_SESSION);
          const run = record.backgroundRuns.find((each) => each.runId === runId);
          return run?.members.some((each) => each.key === key) === true
            ? ok([])
            : err({ kind: "unknown_member" });
        },
      }),
      usage: grant("usage", {}),
      setupSteps: grant("setupSteps", {
        setupSteps: async () => [
          {
            owner: "harness",
            step: "fake-sign-in",
            title: "Sign in to the fake harness",
            status: "done",
          },
        ],
        setupGuide: () => ({
          text: "Step fake-sign-in, field account: the account to sign in with.",
          tools: [],
          check: ({ step, field }) =>
            step === "fake-sign-in" && field === "account"
              ? ok({ title: "Account", from: "", isList: false })
              : err(`${step} has no field ${field}`),
        }),
      }),
      settingsPanel:
        options.settingsView === undefined
          ? NO_SETTINGS_PANEL
          : { on: true, settingsView: options.settingsView },
      toolApprovals: grant("toolApprovals", {
        resolveApproval: async ({ sessionId, callId, decision }) => {
          const live = this.live.get(sessionId);
          if (!live) return err(UNKNOWN_SESSION);
          const waiting = live.turn?.waiting;
          if (waiting?.kind !== "approval" || waiting.callId !== callId)
            return err({ kind: "not_pending" });
          waiting.resume(decision);
          return ok(undefined);
        },
      }),
      agentProfiles: grant("agentProfiles", {
        agentProfiles: async () => options.agentProfiles ?? [],
      }),
      nativeAsks: grant("nativeAsks", {
        answerAsk: async ({ sessionId, askId, answer }) => {
          const live = this.live.get(sessionId);
          if (!live) return err(UNKNOWN_SESSION);
          const waiting = live.turn?.waiting;
          if (waiting?.kind !== "ask" || waiting.askId !== askId)
            return err({ kind: "not_pending" });
          waiting.resume(answer ?? "");
          return ok(undefined);
        },
      }),
    };
  }

  // Test controls (the contract fixture's).

  script(turns: readonly ScriptedTurn[]): void {
    this.store.script.push(...turns);
  }

  release({ sessionId }: { readonly sessionId: SessionId }): void {
    const live = this.live.get(sessionId);
    const waiting = live?.turn?.waiting;
    if (waiting?.kind === "hold") waiting.resume();
    else if (live) this.endCompaction(live, "saved");
  }

  /** A session saved without canopy; returns its `savedId`. */
  saveOutside({ cwd, message }: { readonly cwd: string; readonly message: string }): string {
    const savedId = `saved-${this.store.saved.size + 1}`;
    const key = (n: number) => EntryKeySchema.parse(`${savedId}/s${n}`);
    this.store.saved.set(savedId, {
      sessionId: SessionIdSchema.parse(`fake-${savedId}`),
      cwd,
      firstMessage: message,
      model: { provider: "fake", id: "fake-large" },
      entries: [
        { kind: "user", key: key(1), parts: [{ type: "text", markdown: message }] },
        { kind: "assistant", key: key(2), parts: [{ type: "text", markdown: "saved reply" }] },
      ],
    });
    return savedId;
  }

  /** The next `compact` lasts until `release` or an abort. */
  holdCompaction(): void {
    this.isNextCompactionHeld = true;
  }

  /** A compaction the harness starts on its own, also during a turn; it lasts until `release`. */
  startCompaction({ sessionId }: { readonly sessionId: SessionId }): void {
    const live = this.live.get(sessionId);
    if (live && !live.compaction) this.beginCompaction(live);
  }

  /** The shell commands that run beside the session's turns, by age. */
  setCommandAges({
    sessionId,
    ages,
  }: {
    readonly sessionId: SessionId;
    readonly ages: readonly number[];
  }): void {
    const live = this.live.get(sessionId);
    if (!live) return;
    live.commandAges = ages;
    live.commandStarts = ages.map((age) => Date.now() - age);
    if (!live.turn) this.emit(live, { type: "commandsChanged", sessionId });
  }

  finishBackground({
    sessionId,
    runId,
  }: {
    readonly sessionId: SessionId;
    readonly runId: string;
  }): void {
    const live = this.live.get(sessionId);
    const id = BackgroundRunIdSchema.parse(runId);
    if (!live?.background.delete(id)) return;
    const { backgroundRuns } = live.record;
    const at = backgroundRuns.findIndex((run) => run.runId === runId);
    const run = backgroundRuns[at];
    if (run) {
      const members = run.members.map((member) => ({
        ...member,
        status: "done" as const,
        hasOutput: true,
      }));
      backgroundRuns[at] = { ...run, members };
    }
    this.emit(live, { type: "backgroundIdle", sessionId, runId: id });
  }

  // The port.

  async health(): Promise<HealthReport> {
    return this.healthReport;
  }

  async models(): Promise<Result<HarnessModels, StartFailure>> {
    return this.modelList;
  }

  async start(request: StartRequest): Promise<Result<SessionId, never>> {
    const id = SessionIdSchema.parse(`fake-${this.store.nextSession}`);
    this.store.nextSession += 1;
    this.create({ id, request, model: request.model ?? null, entries: [] });
    return ok(id);
  }

  private create({
    id,
    request,
    model,
    entries,
  }: {
    readonly id: SessionId;
    readonly request: Omit<StartRequest, "model">;
    readonly model: ModelRef | null;
    readonly entries: readonly TranscriptEntry[];
  }): void {
    const record: FakeSessionRecord = {
      id,
      cwd: request.cwd,
      systemPrompt: request.systemPrompt,
      guard: request.guard,
      process: request.process,
      model,
      thinking: null,
      entries: [...entries],
      delivered: new Map(),
      compacted: new Set(),
      backgroundRuns: [],
      lastUserParts: null,
      nextKey: 1,
      nextTurn: 1,
    };
    this.store.sessions.set(id, record);
    this.attachRecord(record, request.tools);
  }

  private async savedSessions({ cwd }: { readonly cwd: string }): Promise<SavedSession[]> {
    return [...this.store.saved]
      .filter(([, saved]) => saved.cwd === cwd)
      .map(([savedId, { sessionId, firstMessage, entries }]) => ({
        savedId,
        sessionId,
        firstMessage,
        messageCount: entries.length,
        modifiedAt: 1_700_000_000_000,
        isBusy: false,
      }))
      .toReversed();
  }

  private async resume({
    savedId,
    ...request
  }: ResumeRequest): Promise<Result<ResumedSession, ResumeFailure>> {
    const saved = this.store.saved.get(savedId);
    if (saved === undefined || saved.cwd !== request.cwd) return err({ kind: "unknown_saved" });
    const { sessionId: id, model, entries } = saved;
    if (!this.live.has(id)) {
      this.create({ id, request, model, entries });
      const live = this.live.get(id);
      if (live) live.isAsleep = true;
    }
    return ok({ sessionId: id, model });
  }

  async attach({
    sessionId,
    tools,
    guard,
    process,
  }: AttachRequest): Promise<Result<void, typeof UNKNOWN_SESSION>> {
    const live = this.live.get(sessionId);
    if (live) {
      live.tools = tools;
      live.record.guard = guard;
      live.record.process = process;
      return ok(undefined);
    }
    const record = this.store.sessions.get(sessionId);
    if (!record) return err(UNKNOWN_SESSION);
    record.guard = guard;
    record.process = process;
    this.attachRecord(record, tools);
    return ok(undefined);
  }

  async sleep({
    sessionId,
  }: {
    readonly sessionId: SessionId;
  }): Promise<Result<void, UnknownSession | SessionBusy>> {
    const live = this.live.get(sessionId);
    if (!live) return err(UNKNOWN_SESSION);
    if (live.turn || live.compaction || live.background.size > 0) return err(SESSION_BUSY);
    live.isAsleep = true;
    return ok(undefined);
  }

  async discard({
    sessionId,
  }: {
    readonly sessionId: SessionId;
  }): Promise<Result<void, typeof UNKNOWN_SESSION>> {
    if (!this.store.sessions.has(sessionId)) return err(UNKNOWN_SESSION);
    const live = this.live.get(sessionId);
    if (live) {
      this.endCompaction(live, "aborted");
      await this.stopTurn(live);
    }
    this.live.delete(sessionId);
    this.store.sessions.delete(sessionId);
    return ok(undefined);
  }

  async deliver(delivery: Delivery): Promise<Result<DeliveryOutcome, typeof UNKNOWN_SESSION>> {
    const live = this.live.get(delivery.sessionId);
    if (!live) return err(UNKNOWN_SESSION);
    while (live.compaction && !live.turn) await live.compaction.done;
    live.isAsleep = false;
    const { delivered } = live.record;
    if (delivered.has(delivery.requestId)) return ok({ kind: "duplicate" });
    if (live.turn && delivery.onlyWhenFree === true) return ok({ kind: "busy" });
    const outcome = await this.apply(live, delivery);
    delivered.set(delivery.requestId, outcome);
    return ok(outcome);
  }

  async abort({
    sessionId,
  }: {
    readonly sessionId: SessionId;
  }): Promise<Result<void, typeof UNKNOWN_SESSION>> {
    const live = this.live.get(sessionId);
    if (!live) return err(UNKNOWN_SESSION);
    this.endCompaction(live, "aborted");
    await this.stopTurn(live);
    return ok(undefined);
  }

  /** Ends the running turn as its step limit or a stopped process does. */
  async cut({ sessionId, by }: { readonly sessionId: SessionId; readonly by: TurnCut }) {
    const live = this.live.get(sessionId);
    if (!live?.turn) throw new Error(`${sessionId} runs no turn`);
    live.turn.cut = by;
    if (by === "process") live.isAsleep = true;
    await this.stopTurn(live);
  }

  async isHeld({ sessionId }: { readonly sessionId: SessionId }): Promise<boolean> {
    return this.live.get(sessionId)?.isAsleep === false;
  }

  async activity({
    sessionId,
  }: {
    readonly sessionId: SessionId;
  }): Promise<Result<SessionActivity, typeof UNKNOWN_SESSION>> {
    const live = this.live.get(sessionId);
    if (!live) return err(UNKNOWN_SESSION);
    if (live.turn) return ok({ kind: "running", turnId: live.turn.turnId });
    if (live.compaction) return ok({ kind: "compacting" });
    const [first, ...rest] = live.background.values();
    return ok(first ? { kind: "background", runs: [first, ...rest] } : { kind: "idle" });
  }

  async endCommands({ sessionId }: { readonly sessionId: SessionId }): Promise<void> {
    this.setCommandAges({ sessionId, ages: [] });
  }

  async commandAges({ sessionId }: { readonly sessionId: SessionId }): Promise<readonly number[]> {
    return this.live.get(sessionId)?.commandAges ?? [];
  }

  commandStarts({ sessionId }: { readonly sessionId: SessionId }): readonly number[] {
    return this.live.get(sessionId)?.commandStarts ?? [];
  }

  subscribe({
    sessionId,
    listener,
  }: {
    readonly sessionId: SessionId;
    readonly listener: HarnessEventListener;
  }): Result<() => void, typeof UNKNOWN_SESSION> {
    const live = this.live.get(sessionId);
    if (!live) return err(UNKNOWN_SESSION);
    live.listeners.add(listener);
    const waiting = live.turn?.waiting;
    if (waiting?.kind === "ask") {
      queueMicrotask(() => {
        if (live.listeners.has(listener) && live.turn?.waiting === waiting) listener(waiting.event);
      });
    }
    return ok(() => {
      live.listeners.delete(listener);
    });
  }

  async transcript({ sessionId }: { readonly sessionId: SessionId }) {
    // Read from what is saved, so also for a session nothing attached since a restart.
    const record = this.store.sessions.get(sessionId);
    if (!record) return err(UNKNOWN_SESSION);
    return ok([...record.entries]);
  }

  async commands({ sessionId }: { readonly sessionId: SessionId }) {
    if (!this.live.has(sessionId)) return err(UNKNOWN_SESSION);
    return ok([...this.store.commands].map((name) => ({ name, source: "extension" as const })));
  }

  async oneShot({ input, signal }: OneShotRequest): Promise<OneShotResult> {
    if (!this.smallModel) return err({ reason: "no_small_model" });
    await Promise.resolve();
    if (signal.aborted) return err({ reason: "aborted" });
    return ok(`one-shot: ${input}`);
  }

  // Optional capabilities.

  private async fork(request: ForkRequest): Promise<Result<SessionId, ForkFailure>> {
    const { at } = request;
    const live = this.live.get(request.sessionId);
    if (!live) return err(UNKNOWN_SESSION);
    if (live.turn) return err(SESSION_BUSY);
    const { entries } = live.record;
    const last =
      at === undefined ? entries.length - 1 : entries.findIndex((entry) => entry.key === at);
    if (at !== undefined && last === -1) return err({ kind: "unknown_entry" });
    const history = entries.slice(0, last + 1);
    const started = await this.start({
      cwd: request.cwd ?? live.record.cwd,
      systemPrompt: request.systemPrompt ?? live.record.systemPrompt,
      tools: request.tools ?? live.tools,
      guard: request.guard,
      process: request.process,
    });
    if (!started.ok) return started;
    this.store.sessions.get(started.value)?.entries.push(...history);
    return started;
  }

  private async compact({
    sessionId,
    requestId,
    instructions,
  }: {
    readonly sessionId: SessionId;
    readonly requestId: RequestId;
    readonly instructions?: string;
  }) {
    const live = this.live.get(sessionId);
    if (!live) return err(UNKNOWN_SESSION);
    if (live.record.compacted.has(requestId)) return ok(undefined);
    if (live.turn || live.compaction) return err(SESSION_BUSY);
    live.isAsleep = false;
    const { done } = this.beginCompaction(live);
    if (this.isNextCompactionHeld) this.isNextCompactionHeld = false;
    else this.endCompaction(live, "saved", instructions);
    if ((await done) !== "saved") {
      return err({ kind: "compact_failed", reason: "The compaction was stopped." } as const);
    }
    live.record.compacted.add(requestId);
    return ok(undefined);
  }

  private beginCompaction(live: LiveSession): Compaction {
    const { promise: done, resolve } = createDeferred<"saved" | "aborted">();
    const compaction = { done, resolve };
    live.compaction = compaction;
    this.emit(live, { type: "compactionStarted", sessionId: live.record.id });
    return compaction;
  }

  private endCompaction(
    live: LiveSession,
    outcome: "saved" | "aborted",
    instructions?: string,
  ): void {
    const { compaction } = live;
    if (!compaction) return;
    live.compaction = null;
    if (outcome === "saved") {
      live.record.entries.push({
        kind: "notice",
        key: nextEntryKey(live.record),
        notice: "compaction",
        text:
          instructions === undefined
            ? "Context compacted."
            : `Context compacted, keeping: ${instructions}`,
      });
    }
    this.emit(live, { type: "compactionEnded", sessionId: live.record.id });
    compaction.resolve(outcome);
  }

  private async retry({
    sessionId,
    requestId,
  }: {
    readonly sessionId: SessionId;
    readonly requestId: RequestId;
  }) {
    const live = this.live.get(sessionId);
    if (!live) return err(UNKNOWN_SESSION);
    const prior = live.record.delivered.get(requestId);
    if (prior !== undefined) return ok(undefined);
    if (live.turn) return err(SESSION_BUSY);
    live.isAsleep = false;
    const parts = live.record.lastUserParts;
    if (!parts) return err({ kind: "nothing_to_retry" } as const);
    const turnId = this.startTurn(live, { sessionId, requestId, parts, whenBusy: "followUp" });
    live.record.delivered.set(requestId, { kind: "started", turnId });
    return ok(undefined);
  }

  private update(sessionId: SessionId, change: (record: FakeSessionRecord) => void) {
    const record = this.live.get(sessionId)?.record;
    if (!record) return err(UNKNOWN_SESSION);
    change(record);
    return ok(undefined);
  }

  // Turns.

  private attachRecord(record: FakeSessionRecord, tools: readonly CanopyTool[]): void {
    this.live.set(record.id, {
      record,
      isAsleep: false,
      tools,
      listeners: new Set(),
      turn: null,
      compaction: null,
      followUps: [],
      background: new Map(),
      commandAges: [],
      commandStarts: [],
    });
  }

  private async apply(live: LiveSession, delivery: Delivery): Promise<DeliveryOutcome> {
    const [first] = delivery.parts;
    const name = first?.type === "text" ? /^\/(\S+)/.exec(first.markdown)?.[1] : undefined;
    if (name !== undefined && this.store.commands.has(name)) return { kind: "handled" };
    const turn = live.turn;
    if (!turn) return { kind: "started", turnId: this.startTurn(live, delivery) };
    switch (delivery.whenBusy) {
      case "steer":
        turn.steers.push(delivery);
        return { kind: "steered", turnId: turn.turnId };
      case "followUp":
        live.followUps.push(delivery);
        return { kind: "queued" };
      case "interrupt":
        await this.stopTurn(live);
        return { kind: "started", turnId: this.startTurn(live, delivery) };
      default: {
        const _exhaustive: never = delivery.whenBusy;
        return _exhaustive;
      }
    }
  }

  /** Aborts the running turn and drops messages it had not taken yet (steers and follow-ups). */
  private async stopTurn(live: LiveSession): Promise<void> {
    const turn = live.turn;
    if (!turn) return;
    live.followUps.length = 0;
    turn.controller.abort();
    await turn.done;
  }

  private startTurn(live: LiveSession, delivery: Delivery): TurnId {
    const turnId = TurnIdSchema.parse(`${live.record.id}/t${live.record.nextTurn}`);
    live.record.nextTurn += 1;
    const turn: RunningTurn = {
      turnId,
      controller: new AbortController(),
      steers: [],
      waiting: null,
      done: Promise.resolve(),
    };
    live.turn = turn;
    turn.done = this.runTurn(live, turn, delivery);
    return turnId;
  }

  private async runTurn(live: LiveSession, turn: RunningTurn, delivery: Delivery): Promise<void> {
    const { record } = live;
    const { sessionId } = delivery;
    const { turnId, controller } = turn;
    const scripted = this.store.script.shift() ?? UNSCRIPTED_TURN;
    record.lastUserParts = delivery.parts;
    this.emit(live, { type: "turnStarted", sessionId, turnId, requestId: delivery.requestId });
    this.addUser(live, turnId, delivery.requestId, delivery.parts);

    let reply: OpenReply | null = null;
    let replies = 0;
    const open = (): OpenReply => {
      if (reply) return reply;
      replies += 1;
      const opened: OpenReply = {
        replyId: ReplyIdSchema.parse(`${turnId}/m${replies}`),
        key: nextEntryKey(record),
        index: record.entries.length,
        parts: [],
      };
      record.entries.push({ kind: "assistant", key: opened.key, at: this.tick(), parts: [] });
      reply = opened;
      this.emit(live, { type: "replyStarted", sessionId, turnId, replyId: opened.replyId });
      return opened;
    };
    const write = (part: AssistantPart, at?: number): number => {
      const current = open();
      const position = at ?? current.parts.length;
      current.parts[position] = part;
      const saved = record.entries[current.index];
      record.entries[current.index] = {
        ...(saved?.kind === "assistant" ? saved : { kind: "assistant", key: current.key }),
        parts: [...current.parts],
      };
      return position;
    };
    const closeReply = (end?: "stopped"): void => {
      if (!reply) return;
      const saved = record.entries[reply.index];
      if (end && saved?.kind === "assistant") {
        record.entries[reply.index] = { ...saved, end };
      }
      const entry = record.entries[reply.index];
      if (entry?.kind === "assistant") {
        this.emit(live, {
          type: "replyEnded",
          sessionId,
          turnId,
          replyId: reply.replyId,
          entry,
        });
      }
      reply = null;
    };
    const writer: ReplyWriter = { open, write };
    const takeSteers = (): void => {
      for (const steer of turn.steers.splice(0)) {
        closeReply();
        this.addUser(live, turnId, steer.requestId, steer.parts);
      }
    };

    let approvalNext: ApprovalStep | undefined;
    let calls = 0;
    for (const step of scripted.steps) {
      await Promise.resolve();
      if (controller.signal.aborted) break;
      takeSteers();
      const done = await this.playStep({
        live,
        turn,
        step,
        writer,
        approvalNext,
        callNumber: calls + 1,
      });
      if (step.kind === "toolCall") calls += 1;
      approvalNext =
        step.kind === "requireApproval"
          ? this.isOn("toolApprovals")
            ? step
            : undefined
          : step.kind === "toolCall"
            ? undefined
            : approvalNext;
      if (!done) break;
    }
    await Promise.resolve();

    let outcome: TurnOutcome;
    if (controller.signal.aborted) {
      outcome =
        turn.cut === undefined
          ? { kind: "aborted" }
          : { kind: "failed", message: `cut by its ${turn.cut}`, cut: turn.cut };
      closeReply("stopped");
    } else {
      takeSteers();
      closeReply();
      outcome = { kind: "completed" };
      if (scripted.usage && this.isOn("usage")) {
        this.emit(live, { type: "usage", sessionId, turnId, usage: scripted.usage });
        record.entries.push({ kind: "usage", key: nextEntryKey(record), usage: scripted.usage });
      }
    }
    live.turn = null;
    this.emit(live, { type: "turnEnded", sessionId, turnId, outcome });
    const next = live.followUps.shift();
    if (next) this.startTurn(live, next);
  }

  /** Plays one step. `false`: the turn was aborted while the step waited. */
  private async playStep(args: {
    readonly live: LiveSession;
    readonly turn: RunningTurn;
    readonly step: ScriptedStep;
    readonly writer: ReplyWriter;
    readonly approvalNext: ApprovalStep | undefined;
    readonly callNumber: number;
  }): Promise<boolean> {
    const { live, turn, step, writer } = args;
    const { write } = writer;
    const { sessionId, turnId } = { sessionId: live.record.id, turnId: turn.turnId };
    switch (step.kind) {
      case "text": {
        const { replyId, parts } = writer.open();
        this.emit(live, {
          type: "textDelta",
          sessionId,
          turnId,
          replyId,
          part: parts.length,
          delta: step.text,
        });
        write({ type: "text", markdown: step.text });
        return true;
      }
      case "thinking": {
        const { replyId, parts } = writer.open();
        this.emit(live, {
          type: "thinkingDelta",
          sessionId,
          turnId,
          replyId,
          part: parts.length,
          delta: step.text,
          redacted: false,
        });
        write({ type: "thinking", text: step.text, redacted: false });
        return true;
      }
      case "hold":
        return (
          (await this.wait<boolean>(turn, (resume) => ({
            kind: "hold",
            resume: () => resume(true),
          }))) ?? false
        );
      case "requireApproval":
        return true;
      case "background": {
        if (!this.isOn("backgroundWork")) return true;
        const run: BackgroundRunRef = {
          runId: BackgroundRunIdSchema.parse(step.runId),
          kind: step.runKind,
          label: step.label,
        };
        live.background.set(run.runId, run);
        const now = this.tick();
        live.record.backgroundRuns.push({
          runId: run.runId,
          kind: run.kind,
          task: run.label,
          createdAt: now,
          members: [
            {
              key: "A",
              label: run.label,
              model: "fake/large",
              status: "running",
              followups: 0,
              tokens: null,
              cost: null,
              startedAt: now,
              updatedAt: now,
              hasOutput: false,
            },
          ],
        });
        this.emit(live, { type: "backgroundBusy", sessionId, ...run });
        return true;
      }
      case "ask": {
        if (!this.isOn("nativeAsks")) return true;
        const askId = AskIdSchema.parse(`${turnId}/a${args.callNumber}`);
        const event = {
          type: "askRequested",
          sessionId,
          turnId,
          askId,
          question: step.question,
          options: step.options,
        } as const;
        // Parked first: a listener may answer while it is told.
        const answered = this.wait<string>(turn, (resume) => ({
          kind: "ask",
          askId,
          event,
          resume,
        }));
        this.emit(live, event);
        const answer = await answered;
        if (answer === null) return false;
        const call: ToolCallView = {
          type: "toolCall",
          id: askId,
          name: "ask",
          kind: "ask",
          paths: [],
          argsSummary: step.question,
          args: { question: step.question, options: [...step.options] },
          status: "done",
          result: { text: answer, images: [] },
        };
        write(call);
        this.emit(live, { type: "toolCallEnded", sessionId, turnId, call });
        return true;
      }
      case "toolCall":
        return this.playToolCall({ ...args, step });
      default: {
        const _exhaustive: never = step;
        return _exhaustive;
      }
    }
  }

  private async playToolCall(args: {
    readonly live: LiveSession;
    readonly turn: RunningTurn;
    readonly step: Extract<ScriptedStep, { kind: "toolCall" }>;
    readonly writer: ReplyWriter;
    readonly approvalNext: ApprovalStep | undefined;
    readonly callNumber: number;
  }): Promise<boolean> {
    const { live, turn, step, writer } = args;
    const { write } = writer;
    const sessionId = live.record.id;
    const { turnId } = turn;
    const base: ToolCallView = {
      type: "toolCall",
      id: `${turnId}/c${args.callNumber}`,
      name: step.name,
      kind: step.toolKind,
      paths: [...step.paths],
      argsSummary: step.paths[0] ?? step.name,
      args: step.args,
      status: args.approvalNext ? "waiting" : "running",
    };
    const at = write(base);
    this.emit(live, {
      type: "toolCallStarted",
      sessionId,
      turnId,
      replyId: writer.open().replyId,
      part: at,
      call: base,
    });

    if (args.approvalNext) {
      const decided = this.wait<ApprovalDecision>(turn, (resume) => ({
        kind: "approval",
        callId: base.id,
        resume,
      }));
      const { readFolders } = args.approvalNext;
      this.emit(live, {
        type: "approvalRequested",
        sessionId,
        turnId,
        call: base,
        ...(readFolders === undefined ? {} : { readFolders }),
      });
      const decision = await decided;
      if (decision === null) {
        write({ ...base, status: "unanswered" }, at);
        return false;
      }
      if (decision.kind === "deny") {
        const denied: ToolCallView = {
          ...base,
          status: "error",
          error: `Denied: ${decision.reason}`,
        };
        write(denied, at);
        this.emit(live, { type: "toolCallEnded", sessionId, turnId, call: denied });
        return true;
      }
    }

    const tool = live.tools.find((candidate) => candidate.name === step.name);
    let result: CanopyToolResult;
    if (tool) {
      result = await tool.execute({
        callId: base.id,
        input: step.args,
        signal: turn.controller.signal,
      });
    } else {
      this.emit(live, {
        type: "toolCallUpdated",
        sessionId,
        turnId,
        callId: base.id,
        outputDelta: step.output,
      });
      result = step.fails
        ? { kind: "error", text: step.output }
        : { kind: "ok", text: step.output };
    }
    const ended: ToolCallView =
      result.kind === "ok"
        ? { ...base, status: "done", result: { text: result.text, images: [] } }
        : { ...base, status: "error", error: result.text };
    write(ended, at);
    this.emit(live, { type: "toolCallEnded", sessionId, turnId, call: ended });
    return true;
  }

  /** Parks the turn until the test resumes it; `null` when the turn is aborted first. */
  private wait<T>(
    turn: RunningTurn,
    park: (resume: (value: T) => void) => Waiting,
  ): Promise<T | null> {
    const { signal } = turn.controller;
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve(null);
        return;
      }
      const onAbort = (): void => {
        turn.waiting = null;
        resolve(null);
      };
      signal.addEventListener("abort", onAbort, { once: true });
      turn.waiting = park((value) => {
        signal.removeEventListener("abort", onAbort);
        turn.waiting = null;
        resolve(value);
      });
    });
  }

  /** A deterministic timestamp for the next saved entry: a second after the last one. */
  private tick(): number {
    this.clock += 1000;
    return this.clock;
  }

  private addUser(
    live: LiveSession,
    turnId: TurnId,
    requestId: RequestId,
    parts: readonly UserPart[],
  ): void {
    const entry = { kind: "user", key: nextEntryKey(live.record), at: this.tick(), parts } as const;
    live.record.entries.push(entry);
    this.emit(live, {
      type: "userMessage",
      sessionId: live.record.id,
      turnId,
      requestId,
      parts,
      entry,
    });
  }

  private isOn(capability: OptionalCapability): boolean {
    return this.capabilities[capability].on;
  }

  private emit(live: LiveSession, event: HarnessEvent): void {
    for (const listener of live.listeners) listener(event);
  }
}
