/**
 * The setup agent (PS-1a): one session per project on its default harness, outside any tree. It
 * reads the repo and proposes changes on the setup's fields; it changes nothing itself. The first
 * message starts it and `close` ends it, with its history.
 */
import { randomUUID } from "node:crypto";
import type { HarnessId } from "@pi-canopy/shared/harness";
import type { ProjectId } from "@pi-canopy/shared/keys";
import type {
  ProjectSetupView,
  SendSetupMessageRequest,
  SetupProposal,
} from "@pi-canopy/shared/project-setup/project-setup";
import type { Project } from "@pi-canopy/shared/projects/project";
import type { ModelRef } from "@pi-canopy/shared/threads/thread-requests";
import type { UserPart } from "@pi-canopy/shared/transcript/transcript-parts";
import type { Logger } from "pino";
import { z } from "zod";
import { ApiRouteError } from "@/app/errors";
import type { HarnessSetupGuide, PendingFailure } from "@/features/harness/port/capabilities";
import { canopyTool } from "@/features/harness/port/canopy-tool";
import type { HarnessEvent } from "@/features/harness/port/events";
import {
  type CanopyTool,
  type Harness,
  type SessionGuard,
  TALK_MAX_STEPS,
} from "@/features/harness/port/harness";
import { RequestIdSchema, type SessionId } from "@/features/harness/port/ids";
import { err, type Result } from "@/features/harness/port/result";
import type { TranscriptEntry } from "@/features/harness/port/transcript";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import { createKeyedLock } from "@/lib/keyed-lock";
import type { AgentRecord, AgentRecords } from "./agent-records";
import { checkCoreChange, CORE_FIELDS_TEXT, shownValue } from "./core-fields";

export type TimedEvent = { readonly event: HarnessEvent; readonly at: number };

/** `reset`: read the transcript again; the session is another one, or its history was summarized. */
export type AgentChange = { readonly kind: "event" } & TimedEvent;
export type AgentListener = (
  change: AgentChange | { readonly kind: "reset" },
) => void | Promise<void>;

export type SetupFacts = {
  readonly project: Project;
  readonly harness: HarnessId;
  readonly model: ModelRef | undefined;
  readonly view: ProjectSetupView;
};

export type AgentTranscript = {
  readonly entries: readonly TranscriptEntry[];
  /** The running turn's events so far; empty while idle. */
  readonly turn: readonly TimedEvent[];
};

type LiveAgent = {
  readonly harness: Harness;
  readonly sessionId: SessionId;
  running: boolean;
  /** Changes with every event, so a read knows whether it missed one. */
  events: number;
  turns: number;
  turn: TimedEvent[];
  stop: () => void;
};

const ONLY_READS =
  "The setup agent only reads this repo. Propose the change with propose_setup instead.";

const ROLE = `You help the user set up a project in canopy, a tool where coding agents work on trees of nodes, each in its own git worktree. The user sees a setup page with one step at a time, and you in a column beside it.

You only read. You never edit files, install anything or run commands that change something. To change a setup field, call propose_setup: the user sees it on that field and accepts or rejects it. Never say a change is made; say you proposed it.

Call read_setup first, for the steps, what each field holds, and what became of your earlier proposals. Look at the repo before you propose: package manifests, task runners, CI config, lockfiles. Propose a value only when it is better than the one the field shows, and give the evidence in \`why\`, in one or two short sentences.

Never read or print the contents of env files or other secrets; their names are enough.

Keep replies to a few plain sentences.`;

const unavailable = (message: string): ApiRouteError =>
  new ApiRouteError({ status: 503, code: "harness_unavailable", message });

function partsOf({ text, images }: SendSetupMessageRequest): UserPart[] {
  return [
    ...(text === "" ? [] : [{ type: "text" as const, markdown: text }]),
    ...images.map(({ mimeType, data }) => ({ type: "image" as const, mimeType, data })),
  ];
}

export class SetupAgents {
  private readonly lives = new Map<ProjectId, LiveAgent>();
  private readonly listeners = new Map<ProjectId, Set<AgentListener>>();
  /** One start, attach or close at a time per project. */
  private readonly lock = createKeyedLock();

  constructor(
    private readonly deps: {
      readonly records: AgentRecords;
      readonly registry: HarnessRegistry;
      /** Throws `not_found` for a project that is gone. */
      readonly facts: (projectId: ProjectId) => Promise<SetupFacts>;
      readonly log: Pick<Logger, "warn">;
      readonly now?: () => number;
    },
  ) {}

  isRunning(projectId: ProjectId): boolean {
    return this.lives.get(projectId)?.running ?? false;
  }

  watch(projectId: ProjectId, listener: AgentListener): () => void {
    const own = this.listeners.get(projectId) ?? new Set();
    this.listeners.set(projectId, own.add(listener));
    return () => {
      own.delete(listener);
      if (own.size === 0 && this.listeners.get(projectId) === own) this.listeners.delete(projectId);
    };
  }

  /** Attaches to the saved session, so a page opened after a restart follows a running turn. */
  open(projectId: ProjectId): Promise<void> {
    return this.lock(projectId, async () => {
      await this.attach(projectId);
    });
  }

  /** Empty without a session. No event falls between the entries and the turn's events. */
  async transcript(projectId: ProjectId): Promise<AgentTranscript> {
    for (;;) {
      const live = this.lives.get(projectId);
      if (live === undefined) return { entries: [], turn: [] };
      const { events, turns } = live;
      const read = await live.harness.transcript({ sessionId: live.sessionId });
      if (this.lives.get(projectId) !== live) continue;
      if (!read.ok) return { entries: [], turn: [] };
      if (live.turns !== turns || (live.events !== events && !live.running)) continue;
      return { entries: read.value, turn: live.running ? [...live.turn] : [] };
    }
  }

  async send(projectId: ProjectId, message: SendSetupMessageRequest): Promise<void> {
    const facts = await this.deps.facts(projectId);
    if (facts.view.phase === "done") {
      throw new ApiRouteError({
        status: 409,
        code: "conflict",
        message: "This project’s setup is finished, so its setup agent is closed.",
      });
    }
    await this.lock(projectId, async () => {
      const live = (await this.current(facts)) ?? (await this.start(facts));
      const sent = await live.harness.deliver({
        sessionId: live.sessionId,
        requestId: RequestIdSchema.parse(message.requestId),
        parts: partsOf(message),
        whenBusy: message.whenBusy,
      });
      if (!sent.ok) {
        this.forget(projectId);
        throw unavailable("The setup agent’s session is gone. Send the message again.");
      }
    });
  }

  async abort(projectId: ProjectId): Promise<void> {
    const live = this.lives.get(projectId);
    await live?.harness.abort({ sessionId: live.sessionId });
  }

  /** Ends the session and removes its history and proposals. */
  close(projectId: ProjectId): Promise<void> {
    return this.lock(projectId, async () => {
      const record = this.deps.records.get(projectId);
      if (record === undefined) return;
      await this.discard(projectId, record);
      this.deps.records.remove(projectId);
      this.tell(projectId, { kind: "reset" });
    });
  }

  /** The project's folder moved: the session sleeps, and the next message opens it there. */
  moved(projectId: ProjectId): Promise<void> {
    return this.lock(projectId, async () => {
      const live = await this.attach(projectId);
      if (live === undefined) return;
      const { harness, sessionId } = live;
      await harness.abort({ sessionId });
      const slept = await harness.sleep({ sessionId });
      live.stop();
      this.lives.delete(projectId);
      // One that will not sleep would go on in the old folder; the next message starts a new one.
      if (!slept.ok) this.forget(projectId);
    });
  }

  /** Stops listening. The sessions go on, and the next server attaches to them. */
  detach(): void {
    for (const live of this.lives.values()) live.stop();
    this.lives.clear();
  }

  private tell(projectId: ProjectId, change: Parameters<AgentListener>[0]): void {
    for (const listener of this.listeners.get(projectId) ?? []) {
      // A page whose snapshot fails must not stop the session's other listeners.
      void (async () => listener(change))().catch((error: unknown) =>
        this.deps.log.warn({ err: error, projectId }, "a setup agent's page was not updated"),
      );
    }
  }

  private guideOf(harness: Harness, cwd: string): HarnessSetupGuide | undefined {
    const { setupSteps } = harness.capabilities;
    return setupSteps.on ? setupSteps.setupGuide({ cwd }) : undefined;
  }

  /** The same for a new session and a reattached one. */
  private sessionParts(harness: Harness, project: Project) {
    const guide = this.guideOf(harness, project.path);
    const guard: SessionGuard = { folder: project.path, writes: false, maxSteps: TALK_MAX_STEPS };
    const tools = [...this.tools(project.id), ...(guide?.tools ?? [])];
    return { guide, guard, tools };
  }

  /** The session on the project's default harness. One on another harness is dropped (HB-5). */
  private async current({ project, harness }: SetupFacts): Promise<LiveAgent | undefined> {
    const record = this.deps.records.get(project.id);
    if (record !== undefined && record.harness !== harness) {
      await this.discard(project.id, record);
      this.deps.records.put(project.id, { ...record, harness, sessionId: null });
      return undefined;
    }
    return this.attach(project.id);
  }

  private async attach(projectId: ProjectId): Promise<LiveAgent | undefined> {
    const known = this.lives.get(projectId);
    if (known !== undefined) return known;
    const record = this.deps.records.get(projectId);
    if (record === undefined || record.sessionId === null) return undefined;
    const { sessionId } = record;
    const found = this.deps.registry.get(record.harness);
    if (!found.ok) return undefined;
    const harness = found.value;
    const { project } = await this.deps.facts(projectId);
    const { tools, guard } = this.sessionParts(harness, project);
    const attached = await harness.attach({ sessionId, tools, guard, process: "shared" });
    if (!attached.ok) {
      this.forget(projectId);
      return undefined;
    }
    return this.follow({ projectId, harness, sessionId });
  }

  private async start({ project, harness: id, model }: SetupFacts): Promise<LiveAgent> {
    const found = this.deps.registry.get(id);
    if (!found.ok) throw unavailable(`${id} is not installed.`);
    const harness = found.value;
    const { guide, tools, guard } = this.sessionParts(harness, project);
    const started = await harness.start({
      cwd: project.path,
      systemPrompt: [
        ROLE,
        `The project is ${project.name}, at ${project.path}. Its base branch is ${project.baseBranch}.`,
        ["The fields you can propose changes on:", CORE_FIELDS_TEXT, guide?.text ?? ""].join("\n"),
      ].join("\n\n"),
      tools,
      guard,
      process: "shared",
      ...(model === undefined ? {} : { model }),
    });
    if (!started.ok) throw unavailable(`${started.error.reason} ${started.error.fixHint}`);
    const sessionId = started.value;
    const proposals = this.deps.records.get(project.id)?.proposals ?? [];
    this.deps.records.put(project.id, { harness: id, sessionId, proposals });
    const live = await this.follow({ projectId: project.id, harness, sessionId });
    this.tell(project.id, { kind: "reset" });
    return live;
  }

  private async follow({
    projectId,
    harness,
    sessionId,
  }: {
    readonly projectId: ProjectId;
    readonly harness: Harness;
    readonly sessionId: SessionId;
  }): Promise<LiveAgent> {
    const live: LiveAgent = {
      harness,
      sessionId,
      running: false,
      events: 0,
      turns: 0,
      turn: [],
      stop: () => undefined,
    };
    const subscribed = harness.subscribe({
      sessionId,
      listener: (event) => this.hear(projectId, live, event),
    });
    if (!subscribed.ok) throw unavailable("The setup agent’s session did not open.");
    live.stop = subscribed.value;
    this.lives.set(projectId, live);
    // A turn can have outlived a restart: its start was not heard here.
    const activity = await harness.activity({ sessionId });
    if (live.events === 0) live.running = activity.ok && activity.value.kind === "running";
    return live;
  }

  private hear(projectId: ProjectId, live: LiveAgent, event: HarnessEvent): void {
    const timed: TimedEvent = { event, at: (this.deps.now ?? Date.now)() };
    live.events += 1;
    if (event.type === "turnStarted") {
      live.running = true;
      live.turns += 1;
      live.turn = [];
    }
    live.turn.push(timed);
    if (event.type === "turnEnded") live.running = false;
    this.refuse(live, event);
    this.tell(projectId, { kind: "event", ...timed });
    if (event.type === "compactionEnded") this.tell(projectId, { kind: "reset" });
  }

  /** Nothing on the setup page answers an approval or the harness's own ask, so neither waits. */
  private refuse({ harness, sessionId }: LiveAgent, event: HarnessEvent): void {
    const { toolApprovals, nativeAsks } = harness.capabilities;
    const warn = (error: unknown) =>
      this.deps.log.warn({ err: error }, "a setup agent's request was not refused");
    const check = (refused: Promise<Result<void, PendingFailure>>) =>
      void refused.then((result) => (result.ok ? undefined : warn(result.error))).catch(warn);
    if (event.type === "approvalRequested" && toolApprovals.on) {
      const decision = { kind: "deny", reason: ONLY_READS } as const;
      check(toolApprovals.resolveApproval({ sessionId, callId: event.call.id, decision }));
    }
    if (event.type === "askRequested" && nativeAsks.on) {
      check(nativeAsks.answerAsk({ sessionId, askId: event.askId, answer: null }));
    }
  }

  /** The harness lost the session; the next message starts a new one. */
  private forget(projectId: ProjectId): void {
    this.lives.get(projectId)?.stop();
    this.lives.delete(projectId);
    const record = this.deps.records.get(projectId);
    if (record !== undefined) this.deps.records.put(projectId, { ...record, sessionId: null });
  }

  private async discard(projectId: ProjectId, record: AgentRecord): Promise<void> {
    this.lives.get(projectId)?.stop();
    this.lives.delete(projectId);
    const found = this.deps.registry.get(record.harness);
    if (record.sessionId === null || !found.ok) return;
    // An unknown session is gone already.
    await found.value.discard({ sessionId: record.sessionId });
  }

  private tools(projectId: ProjectId): CanopyTool[] {
    return [
      canopyTool({
        name: "read_setup",
        description:
          "Reads the setup: its steps, what each field shows now, what canopy detected, and your proposals with the user's decisions.",
        args: z.object({}),
        execute: async () => {
          const { view } = await this.deps.facts(projectId);
          const fields = {
            test: shownValue(view, "test"),
            lint: shownValue(view, "lint"),
            typecheck: shownValue(view, "typecheck"),
            install: shownValue(view, "install"),
            copyFiles: view.worktree.copyFiles,
          };
          const { steps, detected, proposals } = view;
          return { kind: "ok", text: JSON.stringify({ steps, fields, detected, proposals }) };
        },
      }),
      canopyTool({
        name: "propose_setup",
        description:
          "Proposes one change on one setup field. The user sees it on that field and accepts or rejects it. A new proposal on a field replaces your open one there.",
        args: z.object({
          step: z.string().min(1).describe("The step's id, such as checks"),
          field: z.string().min(1).describe("The field in that step, such as lint"),
          to: z.string().trim().min(1).max(500).describe("The new value"),
          why: z.string().trim().min(1).max(400).describe("The evidence, in one or two sentences"),
        }),
        execute: async (change) => {
          const proposed = await this.propose(projectId, change);
          return proposed.ok
            ? { kind: "ok", text: "The user sees it on the field and decides." }
            : { kind: "error", text: proposed.error };
        },
      }),
    ];
  }

  private async propose(
    projectId: ProjectId,
    change: Pick<SetupProposal, "step" | "field" | "to" | "why">,
  ): Promise<Result<void, string>> {
    const { project, view, harness } = await this.deps.facts(projectId);
    const step = view.steps.find((one) => one.step === change.step);
    if (step === undefined) {
      return err(`No step ${change.step}. Steps: ${view.steps.map((one) => one.step).join(", ")}.`);
    }
    const found = this.deps.registry.get(harness);
    const guide = found.ok ? this.guideOf(found.value, project.path) : undefined;
    const checked =
      step.owner === "core"
        ? checkCoreChange(view, change)
        : (guide?.check(change) ?? err(`You cannot propose changes on ${change.step}.`));
    if (!checked.ok) return checked;
    const { title, from, isList } = checked.value;
    if (from === change.to) return err("The field shows that value already.");
    // Read after the last await: the user may have finished setup, or decided on another one.
    const record = this.deps.records.get(projectId);
    if (record === undefined) return err("The setup is finished.");
    const isReplaced = (one: SetupProposal) =>
      one.status === "pending" &&
      one.step === change.step &&
      one.field === change.field &&
      (!isList || one.to === change.to);
    this.deps.records.put(projectId, {
      ...record,
      proposals: [
        ...record.proposals.filter((one) => !isReplaced(one)),
        { ...change, id: randomUUID(), title, from, status: "pending" },
      ],
    });
    return { ok: true, value: undefined };
  }
}
