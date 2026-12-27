import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CAPABILITIES } from "@pi-canopy/shared/harness";
import type { UserPart } from "@pi-canopy/shared/transcript/transcript-parts";
import { describe, expect, it, onTestFinished } from "vitest";
import {
  REQUIRED_CAPABILITIES,
  type CapabilityGrants,
  type OptionalCapability,
} from "./capabilities";
import { type ContractFixture, type ScriptedTurn, writesIn } from "./contract-fixture";
import { EventLog } from "./event-log";
import type { HarnessEvent } from "./events";
import type { CanopyTool, Harness } from "./harness";
import { EntryKeySchema, RequestIdSchema, SessionIdSchema, type SessionId } from "./ids";
import type { TranscriptEntry } from "./transcript";

export interface HarnessContractOptions {
  /** Names the harness in every test title, e.g. `fake (all on)`. */
  readonly name: string;
  /** A fresh fixture per test. */
  readonly make: () => Promise<ContractFixture>;
}

const say = (markdown: string): UserPart[] => [{ type: "text", markdown }];
const request = (id: string) => RequestIdSchema.parse(id);
const usage = { model: "contract", input: 12, output: 3, cacheRead: null, cacheWrite: null };
const textTurn = (text: string): ScriptedTurn => ({ steps: [{ kind: "text", text }], usage: null });
const heldTurn = (before: string, after: string): ScriptedTurn => ({
  steps: [{ kind: "text", text: before }, { kind: "hold" }, { kind: "text", text: after }],
  usage: null,
});

interface Session {
  readonly fixture: ContractFixture;
  readonly harness: Harness;
  readonly sessionId: SessionId;
  readonly log: EventLog;
}

async function open(make: () => Promise<ContractFixture>): Promise<Session> {
  const fixture = await make();
  const { harness } = fixture;
  const started = await harness.start({
    cwd: fixture.cwd,
    systemPrompt: "You are a contract test.",
    tools: [],
    guard: writesIn(fixture.cwd),
    process: "shared",
  });
  if (!started.ok) throw new Error(`start failed: ${started.error.reason}`);
  return {
    fixture,
    harness,
    sessionId: started.value,
    log: new EventLog({ harness, sessionId: started.value }),
  };
}

/** Delivers to an idle session and waits for the turn it starts to end. */
async function runTurn(
  session: Session,
  args: { readonly requestId: string; readonly text: string },
) {
  const delivered = await session.harness.deliver({
    sessionId: session.sessionId,
    requestId: request(args.requestId),
    parts: say(args.text),
    whenBusy: "followUp",
  });
  if (!delivered.ok || delivered.value.kind !== "started") {
    throw new Error(`expected a started turn, got ${JSON.stringify(delivered)}`);
  }
  const { turnId } = delivered.value;
  const ended = await session.log.waitFor("turnEnded", (event) => event.turnId === turnId);
  return { turnId, ended };
}

async function transcriptOf(
  harness: Harness,
  sessionId: SessionId,
): Promise<readonly TranscriptEntry[]> {
  const result = await harness.transcript({ sessionId });
  if (!result.ok) throw new Error(`transcript failed: ${result.error.kind}`);
  return result.value;
}

/** A fork of `session`, to run turns in. */
function forkedSession(session: Session, sessionId: SessionId): Session {
  const { harness } = session;
  return { ...session, sessionId, log: new EventLog({ harness, sessionId }) };
}

const partsOf = (entries: readonly TranscriptEntry[]) =>
  entries.map((entry) =>
    entry.kind === "user" || entry.kind === "assistant" ? entry.parts : null,
  );
const kinds = (entries: readonly TranscriptEntry[]) => entries.map((entry) => entry.kind);
const types = (events: readonly HarnessEvent[]) => events.map((event) => event.type);

/** Starts a held turn and waits until the harness reports the text before the hold. */
async function holdTurn(session: Session, requestId: string) {
  session.fixture.script([heldTurn("before", "after")]);
  const delivered = await session.harness.deliver({
    sessionId: session.sessionId,
    requestId: request(requestId),
    parts: say("hold"),
    whenBusy: "followUp",
  });
  if (!delivered.ok || delivered.value.kind !== "started")
    throw new Error("held turn did not start");
  const { turnId } = delivered.value;
  await session.log.waitFor("textDelta", (event) => event.turnId === turnId);
  return turnId;
}

/**
 * The port's promises, as vitest tests, for any harness (AC-H2). One `describe` per capability,
 * required first, so a failure names the capability it broke (FH-4). An optional capability's
 * tests run only when its flag is on; when off, the suite checks the grant carries a reason and no
 * method.
 */
export function runHarnessContract({ name, make }: HarnessContractOptions): void {
  const optional: Record<OptionalCapability, (when: Register, whenOff: Register) => void> = {
    fork: (when) => {
      when("fork copies the transcript up to the entry", async (make) => {
        const session = await open(make);
        // The entry has a tool call: its result comes along.
        const read = {
          kind: "toolCall",
          name: "read",
          toolKind: "read",
          paths: ["src/a.ts"],
          args: { path: "src/a.ts" },
          output: "contents",
        } as const;
        session.fixture.script([
          { steps: [read, { kind: "text", text: "one" }], usage: null },
          textTurn("two"),
        ]);
        await runTurn(session, { requestId: "r1", text: "first" });
        await runTurn(session, { requestId: "r2", text: "second" });
        const source = await transcriptOf(session.harness, session.sessionId);
        const at = source[1];
        if (!at) throw new Error("no assistant entry to fork at");
        const fork = grant(session.harness, "fork");
        const forked = await fork.fork({
          sessionId: session.sessionId,
          at: at.key,
          guard: writesIn(session.fixture.cwd),
          process: "shared",
        });
        if (!forked.ok) throw new Error(`fork failed: ${forked.error.kind}`);
        expect(forked.value).not.toBe(session.sessionId);
        const copy = await transcriptOf(session.harness, forked.value);
        expect(partsOf(copy)).toEqual(partsOf(source.slice(0, 2)));
        expect(await transcriptOf(session.harness, session.sessionId)).toEqual(source);
        const unknown = await fork.fork({
          sessionId: session.sessionId,
          at: EntryKeySchema.parse("no-such-entry"),
          guard: writesIn(session.fixture.cwd),
          process: "shared",
        });
        expect(unknown).toEqual({ ok: false, error: { kind: "unknown_entry" } });
        expect(
          await fork.fork({
            sessionId: missing,
            guard: writesIn(session.fixture.cwd),
            process: "shared",
          }),
        ).toEqual(unknownSession);
      });

      when("fork without an entry copies the whole transcript, each time anew", async (make) => {
        const session = await open(make);
        const { fork } = grant(session.harness, "fork");
        const empty = await fork({
          sessionId: session.sessionId,
          guard: writesIn(session.fixture.cwd),
          process: "shared",
        });
        if (!empty.ok) throw new Error(`fork failed: ${empty.error.kind}`);
        expect(await transcriptOf(session.harness, empty.value)).toEqual([]);

        session.fixture.script([textTurn("one"), textTurn("in the first fork")]);
        await runTurn(session, { requestId: "r1", text: "first" });
        const source = await transcriptOf(session.harness, session.sessionId);
        const first = await fork({
          sessionId: session.sessionId,
          guard: writesIn(session.fixture.cwd),
          process: "shared",
        });
        if (!first.ok) throw new Error(`fork failed: ${first.error.kind}`);
        await runTurn(forkedSession(session, first.value), { requestId: "f1", text: "go on" });
        const second = await fork({
          sessionId: session.sessionId,
          guard: writesIn(session.fixture.cwd),
          process: "shared",
        });
        if (!second.ok) throw new Error(`fork failed: ${second.error.kind}`);

        expect(new Set([session.sessionId, first.value, second.value]).size).toBe(3);
        const longer = await transcriptOf(session.harness, first.value);
        expect(partsOf(longer)).toEqual([
          ...partsOf(source),
          say("go on"),
          [{ type: "text", markdown: "in the first fork" }],
        ]);
        expect(partsOf(await transcriptOf(session.harness, second.value))).toEqual(partsOf(source));
        expect(await transcriptOf(session.harness, session.sessionId)).toEqual(source);
      });

      when("fork runs its next turn in the folder and with the tools given", async (make) => {
        const session = await open(make);
        const { fork } = grant(session.harness, "fork");
        session.fixture.script([textTurn("one")]);
        await runTurn(session, { requestId: "r1", text: "first" });
        const source = await transcriptOf(session.harness, session.sessionId);

        const cwd = await mkdtemp(join(tmpdir(), "contract-fork-"));
        onTestFinished(() => rm(cwd, { recursive: true, force: true }));
        const notes: unknown[] = [];
        const note: CanopyTool = {
          name: "contract_note",
          description: "Takes a note.",
          parameters: { type: "object", properties: { text: { type: "string" } } },
          execute: async ({ input }) => {
            notes.push(input);
            return { kind: "ok", text: "noted" };
          },
        };
        const forked = await fork({
          sessionId: session.sessionId,
          cwd,
          systemPrompt: "You are a fork.",
          tools: [note],
          guard: writesIn(cwd),
          process: "shared",
        });
        if (!forked.ok) throw new Error(`fork failed: ${forked.error.kind}`);
        const copy = forkedSession(session, forked.value);
        session.fixture.script([
          {
            steps: [
              {
                kind: "toolCall",
                name: "contract_note",
                toolKind: "other",
                paths: [],
                args: { text: "hi" },
                output: "noted",
              },
              // Its own reply, so the calls end in order.
              { kind: "text", text: "then" },
              {
                kind: "toolCall",
                name: "read",
                toolKind: "read",
                paths: ["src/a.ts"],
                // Relative to the fork's folder, this is `src/a.ts`.
                args: { path: join(cwd, "src/a.ts") },
                output: "x",
              },
            ],
            usage: null,
          },
        ]);
        await runTurn(copy, { requestId: "f1", text: "go on" });
        expect(notes).toEqual([{ text: "hi" }]);
        const calls = copy.log.ofType("toolCallEnded").map((event) => event.call);
        expect(calls).toEqual([
          expect.objectContaining({ name: "contract_note", status: "done" }),
          expect.objectContaining({ name: "read", paths: ["src/a.ts"] }),
        ]);
        expect(session.log.ofType("toolCallEnded")).toEqual([]);
        expect(await transcriptOf(session.harness, session.sessionId)).toEqual(source);
      });

      when("fork refuses a busy source", async (make) => {
        const session = await open(make);
        const { fork } = grant(session.harness, "fork");
        await holdTurn(session, "r1");
        expect(
          await fork({
            sessionId: session.sessionId,
            guard: writesIn(session.fixture.cwd),
            process: "shared",
          }),
        ).toEqual({
          ok: false,
          error: { kind: "busy" },
        });
        session.fixture.release({ sessionId: session.sessionId });
        await session.log.waitFor("turnEnded");
      });
    },
    setModel: (when) => {
      when("setModel applies to a session and refuses an unknown one", async (make) => {
        const session = await open(make);
        const { setModel } = grant(session.harness, "setModel");
        expect(
          await setModel({ sessionId: session.sessionId, model: session.fixture.model }),
        ).toEqual({ ok: true, value: undefined });
        expect(await setModel({ sessionId: missing, model: session.fixture.model })).toEqual(
          unknownSession,
        );
        expect(await setModel({ sessionId: session.sessionId, model: null })).toEqual({
          ok: true,
          value: undefined,
        });
        expect(await setModel({ sessionId: missing, model: null })).toEqual(unknownSession);
      });
    },
    setThinking: (when) => {
      when("setThinking applies to a session and refuses an unknown one", async (make) => {
        const session = await open(make);
        const { setThinking } = grant(session.harness, "setThinking");
        const level = session.fixture.thinkingLevel;
        expect(await setThinking({ sessionId: session.sessionId, level })).toEqual({
          ok: true,
          value: undefined,
        });
        expect(await setThinking({ sessionId: missing, level })).toEqual(unknownSession);
        expect(await setThinking({ sessionId: session.sessionId, level: null })).toEqual({
          ok: true,
          value: undefined,
        });
        expect(await setThinking({ sessionId: missing, level: null })).toEqual(unknownSession);
      });
    },
    compact: (when) => {
      when("compact runs on an idle session and refuses a busy one", async (make) => {
        const session = await open(make);
        const { compact } = grant(session.harness, "compact");
        await holdTurn(session, "r1");
        const once = { sessionId: session.sessionId, requestId: request("c1") };
        expect(await compact(once)).toEqual({
          ok: false,
          error: { kind: "busy" },
        });
        session.fixture.release({ sessionId: session.sessionId });
        await session.log.waitFor("turnEnded");
        const before = await transcriptOf(session.harness, session.sessionId);
        expect(await compact(once)).toEqual({ ok: true, value: undefined });
        // The same request again, as after a crash that lost the answer.
        expect(await compact(once)).toEqual({ ok: true, value: undefined });
        expect(session.log.ofType("compactionStarted")).toHaveLength(1);
        expect(await transcriptOf(session.harness, session.sessionId)).toEqual([
          ...before,
          expect.objectContaining({ kind: "notice", notice: "compaction" }),
        ]);
        expect(await compact({ ...once, sessionId: missing })).toEqual(unknownSession);

        session.fixture.script([textTurn("still here")]);
        const { ended } = await runTurn(session, { requestId: "r2", text: "go on" });
        expect(ended.outcome).toEqual({ kind: "completed" });
      });

      when("compact: activity is compacting until compactionEnded, then idle", async (make) => {
        const session = await open(make);
        const { harness, fixture, log, sessionId } = session;
        const { compact } = grant(harness, "compact");
        fixture.script([textTurn("one")]);
        await runTurn(session, { requestId: "r1", text: "hello" });
        fixture.holdCompaction();
        const compacting = compact({
          sessionId,
          requestId: request("c1"),
          instructions: "Keep the paths.",
        });
        await log.waitFor("compactionStarted");
        expect(await harness.activity({ sessionId })).toEqual({
          ok: true,
          value: { kind: "compacting" },
        });
        expect(await compact({ sessionId, requestId: request("c2") })).toEqual({
          ok: false,
          error: { kind: "busy" },
        });
        expect(log.ofType("compactionEnded")).toEqual([]);
        fixture.release({ sessionId });
        await log.waitFor("compactionEnded");
        expect(await harness.activity({ sessionId })).toEqual({
          ok: true,
          value: { kind: "idle" },
        });
        expect(await compacting).toEqual({ ok: true, value: undefined });
        expect(log.ofType("compactionStarted")).toHaveLength(1);
        expect(log.ofType("compactionEnded")).toHaveLength(1);
      });

      when("compact: abort stops it, and the session takes the next message", async (make) => {
        const session = await open(make);
        const { harness, fixture, log, sessionId } = session;
        const { compact } = grant(harness, "compact");
        fixture.script([textTurn("one")]);
        await runTurn(session, { requestId: "r1", text: "hello" });
        const before = await transcriptOf(harness, sessionId);
        fixture.holdCompaction();
        const compacting = compact({ sessionId, requestId: request("c1") });
        await log.waitFor("compactionStarted");
        expect(await harness.abort({ sessionId })).toEqual({ ok: true, value: undefined });
        expect(await compacting).toEqual({
          ok: false,
          error: { kind: "compact_failed", reason: expect.stringMatching(/\S/) },
        });
        expect(log.ofType("compactionEnded")).toHaveLength(1);
        expect(await harness.activity({ sessionId })).toEqual({
          ok: true,
          value: { kind: "idle" },
        });
        expect(await transcriptOf(harness, sessionId)).toEqual(before);
        const { ended } = await runTurn(session, { requestId: "r2", text: "go on" });
        expect(ended.outcome).toEqual({ kind: "completed" });
      });
    },
    retry: (when) => {
      when("retry re-runs the last turn, idempotent on its request id", async (make) => {
        const session = await open(make);
        const { retry } = grant(session.harness, "retry");
        expect(
          await retry({ sessionId: session.sessionId, requestId: request("retry-0") }),
        ).toEqual({
          ok: false,
          error: { kind: "nothing_to_retry" },
        });
        session.fixture.script([textTurn("one"), textTurn("again")]);
        await runTurn(session, { requestId: "r1", text: "first" });
        const retried = await retry({
          sessionId: session.sessionId,
          requestId: request("retry-1"),
        });
        if (!retried.ok) throw new Error(`retry failed: ${retried.error.kind}`);
        await session.log.waitFor("turnEnded", (event) => event.turnId === retried.value.turnId);
        expect(
          await retry({ sessionId: session.sessionId, requestId: request("retry-1") }),
        ).toEqual(retried);
        expect(session.log.ofType("turnStarted")).toHaveLength(2);
      });
    },
    terminal: (when) => {
      const resumeIn = (fixture: ContractFixture, savedId: string) => {
        const grant = fixture.harness.capabilities.terminal;
        if (!isOn(grant)) throw new Error("terminal is off");
        return grant.resume({
          savedId,
          cwd: fixture.cwd,
          systemPrompt: "You are a contract test.",
          tools: [],
          guard: writesIn(fixture.cwd),
          process: "own",
        });
      };
      when("terminal lists a session saved outside canopy and goes on with it", async (make) => {
        const fixture = await make();
        const grant = fixture.harness.capabilities.terminal;
        if (!isOn(grant)) throw new Error("terminal is off");
        expect(await grant.savedSessions({ cwd: fixture.cwd })).toEqual([]);
        const savedId = fixture.saveOutside("from a terminal");
        const [saved] = await grant.savedSessions({ cwd: fixture.cwd });
        expect(saved).toMatchObject({ savedId, firstMessage: "from a terminal", isBusy: false });

        const resumed = await resumeIn(fixture, savedId);
        if (!resumed.ok) throw new Error(`resume failed: ${resumed.error.kind}`);
        const { sessionId, model } = resumed.value;
        expect(sessionId).toBe(saved?.sessionId);
        expect(model).toEqual(fixture.model);
        const { harness } = fixture;
        expect(await harness.isHeld({ sessionId })).toBe(false);
        const before = await transcriptOf(harness, sessionId);
        expect(before.slice(0, 2).map((entry) => entry.kind)).toEqual(["user", "assistant"]);

        fixture.script([textTurn("going on")]);
        const log = new EventLog({ harness, sessionId });
        await runTurn({ fixture, harness, sessionId, log }, { requestId: "r1", text: "more" });
        const after = await transcriptOf(harness, sessionId);
        expect(after.slice(0, before.length)).toEqual(before);
        expect(after.filter((entry) => entry.kind === "user")).toHaveLength(2);
      });
      when("terminal gives the same session for the same saved one", async (make) => {
        const fixture = await make();
        const savedId = fixture.saveOutside("from a terminal");
        const first = await resumeIn(fixture, savedId);
        expect(first.ok).toBe(true);
        expect(await resumeIn(fixture, savedId)).toEqual(first);
        expect(await resumeIn(fixture, "../../etc/passwd")).toEqual({
          ok: false,
          error: { kind: "unknown_saved" },
        });
      });
      when("terminal keeps a resumed session's own file when canopy discards it", async (make) => {
        const fixture = await make();
        const savedId = fixture.saveOutside("from a terminal");
        const first = await resumeIn(fixture, savedId);
        if (!first.ok) throw new Error(`resume failed: ${first.error.kind}`);
        const before = await transcriptOf(fixture.harness, first.value.sessionId);
        await fixture.harness.discard({ sessionId: first.value.sessionId });
        expect(await resumeIn(fixture, savedId)).toEqual(first);
        expect(await transcriptOf(fixture.harness, first.value.sessionId)).toEqual(before);
      });
    },
    backgroundWork: (when) => {
      when("backgroundWork lists a session's runs, also after a restart", async (make) => {
        const session = await open(make);
        const { sessionId, fixture, log } = session;
        const grant = session.harness.capabilities.backgroundWork;
        if (!isOn(grant)) throw new Error("backgroundWork is off");
        expect(await grant.backgroundRuns({ sessionId })).toEqual({ ok: true, value: [] });
        fixture.script([
          {
            steps: [
              { kind: "background", runId: "bg-1", runKind: "subagent", label: "Scout" },
              { kind: "text", text: "spawned" },
            ],
            usage: null,
          },
        ]);
        await runTurn(session, { requestId: "r1", text: "spawn" });
        const { runId } = await log.waitFor("backgroundBusy");
        const run = { runId, kind: "subagent", task: "Scout" };
        const listed = await grant.backgroundRuns({ sessionId });
        expect(listed).toMatchObject({
          ok: true,
          value: [{ ...run, members: [{ status: "running" }] }],
        });
        const key = (listed.ok ? listed.value[0]?.members[0]?.key : undefined) ?? "";
        const file = { sessionId, runId, key, file: "output" } as const;
        expect(await grant.backgroundMemberFile(file)).toEqual({
          ok: true,
          value: { truncated: false },
        });
        expect(await grant.backgroundMemberTranscript({ sessionId, runId, key })).toEqual({
          ok: true,
          value: [],
        });
        const unknownMember = { ok: false, error: { kind: "unknown_member" } };
        for (const other of [{ key: "../" + key }, { runId: "../" + runId }]) {
          expect(await grant.backgroundMemberFile({ ...file, ...other })).toEqual(unknownMember);
          expect(
            await grant.backgroundMemberTranscript({ sessionId, runId, key, ...other }),
          ).toEqual(unknownMember);
        }
        expect(await grant.backgroundRuns({ sessionId: missing })).toEqual(unknownSession);
        expect(await grant.backgroundMemberFile({ ...file, sessionId: missing })).toEqual(
          unknownSession,
        );

        fixture.finishBackground({ sessionId, runId: "bg-1" });
        await log.waitFor("backgroundIdle", (event) => event.runId === runId);
        const restarted = (await fixture.restart()).capabilities.backgroundWork;
        if (!isOn(restarted)) throw new Error("backgroundWork is off");
        expect(await restarted.backgroundRuns({ sessionId })).toMatchObject({
          ok: true,
          value: [{ ...run, members: [{ status: "done" }] }],
        });
      });
      when(
        "backgroundWork keeps the session busy until the run goes idle (AC-H6)",
        async (make) => {
          const session = await open(make);
          session.fixture.script([
            {
              steps: [
                { kind: "background", runId: "bg-1", runKind: "subagent", label: "Scout" },
                { kind: "text", text: "spawned" },
              ],
              usage: null,
            },
          ]);
          await runTurn(session, { requestId: "r1", text: "spawn" });
          const busy = await session.log.waitFor("backgroundBusy");
          expect(busy).toMatchObject({ kind: "subagent", label: "Scout" });
          expect(await session.harness.activity({ sessionId: session.sessionId })).toMatchObject({
            ok: true,
            value: { kind: "background", runs: [{ runId: busy.runId, kind: "subagent" }] },
          });
          expect(await session.harness.sleep({ sessionId: session.sessionId })).toEqual({
            ok: false,
            error: { kind: "busy" },
          });
          session.fixture.finishBackground({ sessionId: session.sessionId, runId: "bg-1" });
          await session.log.waitFor("backgroundIdle", (event) => event.runId === busy.runId);
          expect(await session.harness.activity({ sessionId: session.sessionId })).toEqual({
            ok: true,
            value: { kind: "idle" },
          });
        },
      );
    },
    usage: (when, whenOff) => {
      whenOff("usage off: a turn with usage reports none", async (make) => {
        const session = await open(make);
        session.fixture.script([{ steps: [{ kind: "text", text: "counted" }], usage }]);
        await runTurn(session, { requestId: "r1", text: "one" });
        expect(session.log.ofType("usage")).toEqual([]);
        const entries = await transcriptOf(session.harness, session.sessionId);
        expect(entries.filter((entry) => entry.kind === "usage")).toEqual([]);
      });
      when("usage is reported when known and absent, not zero, when not (US-2)", async (make) => {
        const session = await open(make);
        session.fixture.script([
          { steps: [{ kind: "text", text: "counted" }], usage },
          textTurn("uncounted"),
        ]);
        const counted = await runTurn(session, { requestId: "r1", text: "one" });
        const uncounted = await runTurn(session, { requestId: "r2", text: "two" });
        const reports = session.log.ofType("usage");
        expect(reports.map((event) => event.turnId)).toEqual([counted.turnId]);
        expect(reports[0]?.usage).toEqual(usage);
        expect(reports.some((event) => event.turnId === uncounted.turnId)).toBe(false);
        const entries = await transcriptOf(session.harness, session.sessionId);
        expect(entries.filter((entry) => entry.kind === "usage")).toEqual([
          expect.objectContaining({ usage }),
        ]);
      });
    },
    setupSteps: (when) => {
      when("setupSteps lists harness-owned steps", async (make) => {
        const fixture = await make();
        const steps = await grant(fixture.harness, "setupSteps").setupSteps({ cwd: fixture.cwd });
        for (const step of steps) expect(step.owner).toBe("harness");
      });
    },
    settingsPanel: (when) => {
      when("settingsPanel returns the harness's settings view", async (make) => {
        const fixture = await make();
        const view = await grant(fixture.harness, "settingsPanel").settingsView();
        expect(view.harness).toBe(fixture.harness.id);
      });
    },
    agentProfiles: (when) => {
      when("agentProfiles lists each definition once", async (make) => {
        const { harness } = await make();
        const names = (await grant(harness, "agentProfiles").agentProfiles()).map((p) => p.name);
        expect(new Set(names).size).toBe(names.length);
      });
    },
    toolApprovals: (when) => {
      when(
        "toolApprovals holds a call until approved, and a denial fails the call",
        async (make) => {
          const session = await open(make);
          const call = {
            kind: "toolCall",
            name: "bash",
            toolKind: "shell",
            paths: [],
            args: { command: "ls" },
            output: "a.ts",
          } as const;
          session.fixture.script([
            {
              steps: [{ kind: "requireApproval" }, call, { kind: "requireApproval" }, call],
              usage: null,
            },
          ]);
          const { resolveApproval } = grant(session.harness, "toolApprovals");
          await session.harness.deliver({
            sessionId: session.sessionId,
            requestId: request("r1"),
            parts: say("run"),
            whenBusy: "followUp",
          });

          const first = await session.log.waitFor("approvalRequested");
          expect(first.call.status).toBe("waiting");
          expect(session.log.ofType("toolCallEnded")).toHaveLength(0);
          expect(
            await resolveApproval({
              sessionId: session.sessionId,
              callId: "not-a-call",
              decision: { kind: "approve" },
            }),
          ).toEqual({
            ok: false,
            error: { kind: "not_pending" },
          });
          expect(
            await resolveApproval({
              sessionId: session.sessionId,
              callId: first.call.id,
              decision: { kind: "approve" },
            }),
          ).toEqual({
            ok: true,
            value: undefined,
          });
          const approved = await session.log.waitFor(
            "toolCallEnded",
            (event) => event.call.id === first.call.id,
          );
          expect(approved.call.status).toBe("done");

          const second = await session.log.waitFor(
            "approvalRequested",
            (event) => event.call.id !== first.call.id,
          );
          await resolveApproval({
            sessionId: session.sessionId,
            callId: second.call.id,
            decision: { kind: "deny", reason: "No." },
          });
          const denied = await session.log.waitFor(
            "toolCallEnded",
            (event) => event.call.id === second.call.id,
          );
          expect(denied.call.status).toBe("error");
          expect((await session.log.waitFor("turnEnded")).outcome).toEqual({ kind: "completed" });
        },
      );
    },
    nativeAsks: (when) => {
      when("an ask can be answered by the listener that hears of it", async (make) => {
        const { fixture, harness, sessionId, log } = await open(make);
        const { answerAsk } = grant(harness, "nativeAsks");
        const answered: ReturnType<typeof answerAsk>[] = [];
        harness.subscribe({
          sessionId,
          listener: (event) => {
            if (event.type !== "askRequested") return;
            answered.push(answerAsk({ sessionId, askId: event.askId, answer: null }));
          },
        });
        fixture.script([
          { steps: [{ kind: "ask", question: "Which?", options: ["a", "b"] }], usage: null },
        ]);
        await harness.deliver({
          sessionId,
          requestId: request("r1"),
          parts: say("ask"),
          whenBusy: "followUp",
        });
        expect((await log.waitFor("turnEnded")).outcome).toEqual({ kind: "completed" });
        expect(await Promise.all(answered)).toEqual([{ ok: true, value: undefined }]);
      });
      when(
        "nativeAsks turns the harness's ask into a canopy ask and resumes with the answer",
        async (make) => {
          const session = await open(make);
          session.fixture.script([
            {
              steps: [
                { kind: "ask", question: "Which?", options: ["a", "b"] },
                { kind: "text", text: "ok" },
              ],
              usage: null,
            },
          ]);
          const { answerAsk } = grant(session.harness, "nativeAsks");
          await session.harness.deliver({
            sessionId: session.sessionId,
            requestId: request("r1"),
            parts: say("ask"),
            whenBusy: "followUp",
          });
          const ask = await session.log.waitFor("askRequested");
          expect(ask).toMatchObject({ question: "Which?", options: ["a", "b"] });
          expect(await session.harness.activity({ sessionId: session.sessionId })).toMatchObject({
            ok: true,
            value: { kind: "running" },
          });
          // Someone who subscribes now hears it too, as after a server restart.
          const late = new EventLog({ harness: session.harness, sessionId: session.sessionId });
          expect(await late.waitFor("askRequested")).toEqual(ask);
          expect(
            await answerAsk({ sessionId: session.sessionId, askId: ask.askId, answer: "b" }),
          ).toEqual({ ok: true, value: undefined });
          expect((await session.log.waitFor("turnEnded")).outcome).toEqual({ kind: "completed" });
          expect(
            await answerAsk({ sessionId: session.sessionId, askId: ask.askId, answer: "b" }),
          ).toEqual({
            ok: false,
            error: { kind: "not_pending" },
          });
          expect(late.ofType("askRequested")).toHaveLength(1);
        },
      );
      when("abort ends a turn that waits for an ask, and the ask with it", async (make) => {
        const session = await open(make);
        const { sessionId, harness } = session;
        session.fixture.script([
          { steps: [{ kind: "ask", question: "Which?", options: ["a", "b"] }], usage: null },
        ]);
        await harness.deliver({
          sessionId,
          requestId: request("r1"),
          parts: say("ask"),
          whenBusy: "followUp",
        });
        const { askId } = await session.log.waitFor("askRequested");
        expect(await harness.abort({ sessionId })).toEqual({ ok: true, value: undefined });
        expect((await session.log.waitFor("turnEnded")).outcome).toEqual({ kind: "aborted" });
        const { answerAsk } = grant(harness, "nativeAsks");
        expect(await answerAsk({ sessionId, askId, answer: "a" })).toEqual({
          ok: false,
          error: { kind: "not_pending" },
        });
      });
    },
  };

  describe(`harness contract: ${name}`, () => {
    describe("required: health", () => {
      it("health is available, or unavailable with a reason and a fix hint (HP-2)", async () => {
        const fixture = await make();
        const health = await fixture.harness.health();
        const said = expect.stringMatching(/\S/);
        expect(health).toEqual(
          health.kind === "available"
            ? { kind: "available" }
            : { kind: "unavailable", reason: said, fixHint: said },
        );
      });
    });

    describe("required: models", () => {
      it("models lists each model once, and the default is null or listed", async () => {
        const { harness } = await make();
        const result = await harness.models();
        if (!result.ok) throw new Error(result.error.reason);
        const keys = result.value.models.map((model) => `${model.provider}/${model.id}`);
        expect(new Set(keys).size).toBe(keys.length);
        const { defaultModel } = result.value;
        expect([null, ...keys]).toContain(
          defaultModel === null ? null : `${defaultModel.provider}/${defaultModel.id}`,
        );
      });
    });

    describe("required: capabilities", () => {
      it("capabilities declare every flag, with the required ones on", async () => {
        const { harness } = await make();
        expect(Object.keys(harness.capabilities).toSorted()).toEqual([...CAPABILITIES].toSorted());
        const requiredOff = REQUIRED_CAPABILITIES.filter(
          (capability) => !harness.capabilities[capability].on,
        );
        expect(requiredOff).toEqual([]);
      });
    });

    describe("required: delivery", () => {
      it("delivery to an idle session runs one turn: started, user message, …, ended", async () => {
        const session = await open(make);
        session.fixture.script([textTurn("hello back")]);
        const { turnId, ended } = await runTurn(session, { requestId: "r1", text: "hello" });
        const events = session.log.events;
        expect(events[0]).toMatchObject({ type: "turnStarted", turnId, requestId: "r1" });
        expect(events.at(-1)).toBe(ended);
        expect(ended.outcome).toEqual({ kind: "completed" });
        expect(types(events)).toContain("userMessage");
        expect(types(events)).toContain("textDelta");
        for (const event of events) expect(event.sessionId).toBe(session.sessionId);
        expect(await session.harness.activity({ sessionId: session.sessionId })).toEqual({
          ok: true,
          value: { kind: "idle" },
        });
      });

      it("delivery is idempotent on the request id", async () => {
        const session = await open(make);
        session.fixture.script([textTurn("once"), textTurn("twice")]);
        await runTurn(session, { requestId: "r1", text: "hello" });
        const again = await session.harness.deliver({
          sessionId: session.sessionId,
          requestId: request("r1"),
          parts: say("hello"),
          whenBusy: "followUp",
        });
        expect(again).toEqual({ ok: true, value: { kind: "duplicate" } });
        expect(session.log.ofType("turnStarted")).toHaveLength(1);
        expect(kinds(await transcriptOf(session.harness, session.sessionId))).toEqual([
          "user",
          "assistant",
        ]);
      });

      it("delivery to an unknown session fails with unknown_session", async () => {
        const { harness } = await make();
        expect(
          await harness.deliver({
            sessionId: missing,
            requestId: request("r1"),
            parts: say("hi"),
            whenBusy: "followUp",
          }),
        ).toEqual(unknownSession);
        expect(await harness.activity({ sessionId: missing })).toEqual(unknownSession);
        expect(await harness.transcript({ sessionId: missing })).toEqual(unknownSession);
      });
    });

    describe("required: transcript", () => {
      it("transcript after a turn has the user and assistant entries, keys unique and stable across reads (TR-1)", async () => {
        const session = await open(make);
        session.fixture.script([textTurn("reply")]);
        await runTurn(session, { requestId: "r1", text: "ask" });
        const first = await transcriptOf(session.harness, session.sessionId);
        expect(first).toEqual([
          expect.objectContaining({ kind: "user", parts: say("ask") }),
          expect.objectContaining({
            kind: "assistant",
            parts: [{ type: "text", markdown: "reply" }],
          }),
        ]);
        expect(new Set(first.map((entry) => entry.key)).size).toBe(first.length);
        expect(await transcriptOf(session.harness, session.sessionId)).toEqual(first);
      });

      it("transcript tool calls carry their kind and paths (pi-kit §5)", async () => {
        const session = await open(make);
        session.fixture.script([
          {
            steps: [
              {
                kind: "toolCall",
                name: "edit",
                toolKind: "edit",
                paths: ["src/a.ts"],
                args: { path: "src/a.ts" },
                output: "edited",
              },
              {
                kind: "toolCall",
                name: "grep",
                toolKind: "search",
                paths: ["src"],
                args: { pattern: "x", path: "src" },
                output: "boom",
                fails: true,
              },
            ],
            usage: null,
          },
        ]);
        await runTurn(session, { requestId: "r1", text: "edit" });
        const [started] = session.log.ofType("toolCallStarted");
        expect(started?.call).toMatchObject({ kind: "edit", paths: ["src/a.ts"] });
        const ended = session.log.ofType("toolCallEnded").map((event) => event.call);
        expect(ended).toEqual([
          expect.objectContaining({ kind: "edit", paths: ["src/a.ts"], status: "done" }),
          expect.objectContaining({ kind: "search", paths: ["src"], status: "error" }),
        ]);
        const assistant = (await transcriptOf(session.harness, session.sessionId)).find(
          (entry) => entry.kind === "assistant",
        );
        expect(assistant).toMatchObject({ parts: ended });
      });
    });

    describe("required: streaming", () => {
      const indexed = (events: readonly HarnessEvent[]) =>
        events.filter(
          (event) =>
            event.type === "textDelta" ||
            event.type === "thinkingDelta" ||
            event.type === "toolCallStarted",
        );

      it("streaming: replyStarted precedes the reply's deltas, and part indexes are dense from 0 per reply", async () => {
        const session = await open(make);
        session.fixture.script([
          {
            steps: [
              { kind: "thinking", text: "hmm" },
              { kind: "text", text: "one" },
              { kind: "text", text: "two" },
              {
                kind: "toolCall",
                name: "read",
                toolKind: "read",
                paths: ["src/a.ts"],
                args: { path: "src/a.ts" },
                output: "x",
              },
              { kind: "text", text: "three" },
            ],
            usage: null,
          },
        ]);
        await runTurn(session, { requestId: "r1", text: "go" });
        const { events } = session.log;
        const started = session.log.ofType("replyStarted");
        expect(started.length).toBeGreaterThan(0);
        for (const reply of started) {
          const first = events.findIndex(
            (event) => "replyId" in event && event.replyId === reply.replyId,
          );
          expect(events[first], "replyStarted is the first event of its reply").toBe(reply);
        }
        for (const reply of started) {
          const seen: number[] = [];
          for (const event of indexed(events)) {
            if (!("replyId" in event) || event.replyId !== reply.replyId) continue;
            if (!("part" in event)) continue;
            if (!seen.includes(event.part)) seen.push(event.part);
          }
          expect(seen, `parts of ${reply.replyId} in order of first appearance`).toEqual(
            seen.map((_part, index) => index),
          );
        }
        // A text block may arrive as several deltas; joined, a part's deltas are the saved text.
        const saved = await transcriptOf(session.harness, session.sessionId);
        for (const ended of session.log.ofType("replyEnded")) {
          const entry = saved.find((candidate) => candidate.key === ended.entry.key);
          if (entry?.kind !== "assistant") throw new Error("saved reply not found");
          const joined = new Map<number, string>();
          for (const event of session.log.ofType("textDelta")) {
            if (event.replyId !== ended.replyId) continue;
            joined.set(event.part, (joined.get(event.part) ?? "") + event.delta);
          }
          for (const [part, text] of joined) {
            expect(entry.parts[part], `part ${part} of ${ended.replyId}`).toMatchObject({
              type: "text",
              markdown: text,
            });
          }
        }
      });

      it("streaming: replyEnded carries the saved entry, equal to the one in transcript()", async () => {
        const session = await open(make);
        session.fixture.script([heldTurn("before", "after")]);
        const delivered = await session.harness.deliver({
          sessionId: session.sessionId,
          requestId: request("r1"),
          parts: say("go"),
          whenBusy: "followUp",
        });
        if (!delivered.ok || delivered.value.kind !== "started") throw new Error("no turn");
        await session.log.waitFor("textDelta");
        // A steer closes the first reply, so the turn has two replies.
        await session.harness.deliver({
          sessionId: session.sessionId,
          requestId: request("r2"),
          parts: say("also"),
          whenBusy: "steer",
        });
        session.fixture.release({ sessionId: session.sessionId });
        await session.log.waitFor("turnEnded");
        const saved = await transcriptOf(session.harness, session.sessionId);
        const ended = session.log.ofType("replyEnded");
        const started = session.log.ofType("replyStarted");
        expect(ended).toHaveLength(started.length);
        expect(new Set(started.map((event) => event.replyId)).size).toBe(started.length);
        for (const event of ended) {
          expect(saved.find((entry) => entry.key === event.entry.key)).toEqual(event.entry);
          const { events } = session.log;
          expect(events.indexOf(event)).toBeGreaterThan(
            events.findIndex(
              (other) => other.type === "replyStarted" && other.replyId === event.replyId,
            ),
          );
          expect(events.indexOf(event)).toBeLessThan(
            events.findIndex((other) => other.type === "turnEnded"),
          );
        }
        // The second reply starts its parts again at 0.
        const second = started[1];
        if (!second) throw new Error("expected two replies");
        const secondParts = indexed(session.log.events)
          .filter((event) => "replyId" in event && event.replyId === second.replyId)
          .map((event) => ("part" in event ? event.part : -1));
        expect(secondParts[0]).toBe(0);
      });
    });

    describe("required: attach", () => {
      it("attach after a restart sees the same transcript and still dedupes delivery", async () => {
        const session = await open(make);
        session.fixture.script([textTurn("before restart")]);
        await runTurn(session, { requestId: "r1", text: "hello" });
        const before = await transcriptOf(session.harness, session.sessionId);
        const restarted = await session.fixture.restart();
        expect(await transcriptOf(restarted, session.sessionId)).toEqual(before);
        expect(
          await restarted.attach({
            sessionId: missing,
            tools: [],
            guard: writesIn(session.fixture.cwd),
            process: "shared",
          }),
        ).toEqual(unknownSession);
        expect(
          await restarted.attach({
            sessionId: session.sessionId,
            tools: [],
            guard: writesIn(session.fixture.cwd),
            process: "shared",
          }),
        ).toEqual({
          ok: true,
          value: undefined,
        });
        expect(await transcriptOf(restarted, session.sessionId)).toEqual(before);
        expect(
          await restarted.deliver({
            sessionId: session.sessionId,
            requestId: request("r1"),
            parts: say("hello"),
            whenBusy: "followUp",
          }),
        ).toEqual({
          ok: true,
          value: { kind: "duplicate" },
        });
      });
    });

    describe("required: sleep", () => {
      it("a session that slept keeps its history and its listeners, and a message wakes it", async () => {
        const session = await open(make);
        const { harness, sessionId, fixture } = session;
        fixture.script([textTurn("one")]);
        await runTurn(session, { requestId: "r1", text: "first" });
        const before = await transcriptOf(harness, sessionId);

        expect(await harness.sleep({ sessionId })).toEqual({ ok: true, value: undefined });
        expect(await harness.isHeld({ sessionId })).toBe(false);
        expect(await harness.activity({ sessionId })).toEqual({
          ok: true,
          value: { kind: "idle" },
        });
        expect(await transcriptOf(harness, sessionId)).toEqual(before);
        // None of these needs a process.
        expect(await harness.sleep({ sessionId })).toEqual({ ok: true, value: undefined });
        expect(await harness.abort({ sessionId })).toEqual({ ok: true, value: undefined });
        expect(await harness.isHeld({ sessionId })).toBe(false);

        fixture.script([textTurn("two")]);
        const { ended } = await runTurn(session, { requestId: "r2", text: "second" });
        expect(ended.outcome).toEqual({ kind: "completed" });
        expect(await harness.isHeld({ sessionId })).toBe(true);
        const after = await transcriptOf(harness, sessionId);
        expect(after.slice(0, before.length)).toEqual(before);
        expect(partsOf(after).slice(-2)).toEqual([say("second"), say("two")]);
      });

      it("a session that never ran a turn sleeps and wakes too", async () => {
        const session = await open(make);
        const { harness, sessionId, fixture } = session;
        expect(await harness.sleep({ sessionId })).toEqual({ ok: true, value: undefined });
        fixture.script([textTurn("one")]);
        const { ended } = await runTurn(session, { requestId: "r1", text: "first" });
        expect(ended.outcome).toEqual({ kind: "completed" });
        expect(partsOf(await transcriptOf(harness, sessionId))).toEqual([say("first"), say("one")]);
      });

      it("a known message does not run again after a sleep", async () => {
        const session = await open(make);
        const { harness, sessionId, fixture } = session;
        fixture.script([textTurn("one")]);
        await runTurn(session, { requestId: "r1", text: "first" });
        await harness.sleep({ sessionId });
        expect(
          await harness.deliver({
            sessionId,
            requestId: request("r1"),
            parts: say("first"),
            whenBusy: "followUp",
          }),
        ).toEqual({ ok: true, value: { kind: "duplicate" } });
      });

      it("refuses while a turn runs, and the turn goes on", async () => {
        const session = await open(make);
        const { harness, sessionId, fixture } = session;
        const turnId = await holdTurn(session, "r1");
        expect(await harness.sleep({ sessionId })).toEqual({ ok: false, error: { kind: "busy" } });
        fixture.release({ sessionId });
        const ended = await session.log.waitFor("turnEnded", (event) => event.turnId === turnId);
        expect(ended.outcome).toEqual({ kind: "completed" });
      });

      it("a message that meets a sleep runs once, whichever comes first", async () => {
        const session = await open(make);
        const { harness, sessionId, fixture } = session;
        const texts = ["a", "b", "c", "d", "e", "f"];
        for (const [index, text] of texts.entries()) {
          fixture.script([textTurn(`re: ${text}`)]);
          const deliver = () => runTurn(session, { requestId: `r-${text}`, text });
          const sleep = () => harness.sleep({ sessionId });
          const [first, second] = index % 2 === 0 ? [sleep, deliver] : [deliver, sleep];
          await Promise.all([first(), second()]);
        }
        expect(partsOf(await transcriptOf(harness, sessionId))).toEqual(
          texts.flatMap((text) => [say(text), say(`re: ${text}`)]),
        );
      });

      it("a session that slept lists its commands; an unknown one is unknown", async () => {
        const { harness, sessionId } = await open(make);
        const awake = await harness.commands({ sessionId });
        expect(awake.ok).toBe(true);
        expect(await harness.sleep({ sessionId })).toEqual({ ok: true, value: undefined });
        expect(await harness.commands({ sessionId })).toEqual(awake);
        expect(await harness.commands({ sessionId: missing })).toEqual(unknownSession);
      });

      it("an unknown session does not sleep", async () => {
        const { harness } = await make();
        expect(await harness.sleep({ sessionId: missing })).toEqual(unknownSession);
      });
    });

    describe("required: discard", () => {
      it("a discarded session is unknown, also after a restart, and others still work", async () => {
        const session = await open(make);
        const { harness, fixture } = session;
        const kept = await harness.start({
          cwd: fixture.cwd,
          systemPrompt: "Kept.",
          tools: [],
          guard: writesIn(fixture.cwd),
          process: "shared",
        });
        if (!kept.ok) throw new Error(`start failed: ${kept.error.reason}`);
        const other = forkedSession(session, kept.value);
        const { sessionId } = session;
        expect(await harness.isHeld({ sessionId })).toBe(true);
        expect(await harness.discard({ sessionId })).toEqual({ ok: true, value: undefined });
        const isUnknownTo = async (current: Harness) => {
          expect(await current.isHeld({ sessionId })).toBe(false);
          expect(await current.activity({ sessionId })).toEqual(unknownSession);
          expect(await current.transcript({ sessionId })).toEqual(unknownSession);
          expect(
            await current.attach({
              sessionId,
              tools: [],
              guard: writesIn(fixture.cwd),
              process: "shared",
            }),
          ).toEqual(unknownSession);
          expect(await current.discard({ sessionId })).toEqual(unknownSession);
        };
        await isUnknownTo(harness);
        fixture.script([textTurn("still here")]);
        const { ended } = await runTurn(other, { requestId: "r1", text: "hello" });
        expect(ended.outcome).toEqual({ kind: "completed" });

        const restarted = await fixture.restart();
        await isUnknownTo(restarted);
        expect(
          await restarted.attach({
            sessionId: kept.value,
            tools: [],
            guard: writesIn(fixture.cwd),
            process: "shared",
          }),
        ).toEqual({
          ok: true,
          value: undefined,
        });
      });

      it("discards a session while its turn runs", async () => {
        const session = await open(make);
        const { harness, sessionId, fixture } = session;
        await holdTurn(session, "r1");
        expect(await harness.discard({ sessionId })).toEqual({ ok: true, value: undefined });
        expect(session.log.ofType("turnEnded")).toHaveLength(1);
        expect(await harness.activity({ sessionId })).toEqual(unknownSession);
        expect(
          await harness.attach({
            sessionId,
            tools: [],
            guard: writesIn(fixture.cwd),
            process: "shared",
          }),
        ).toEqual(unknownSession);
      });

      it("discards a session nothing attached since a restart", async () => {
        const { fixture, sessionId } = await open(make);
        const restarted = await fixture.restart();
        expect(await restarted.discard({ sessionId })).toEqual({ ok: true, value: undefined });
        expect(
          await restarted.attach({
            sessionId,
            tools: [],
            guard: writesIn(fixture.cwd),
            process: "shared",
          }),
        ).toEqual(unknownSession);
      });

      it("discarding an unknown session says so", async () => {
        const { harness } = await make();
        expect(await harness.discard({ sessionId: missing })).toEqual(unknownSession);
      });
    });

    describe("required: abort", () => {
      it("abort ends the running turn as aborted and leaves the session idle", async () => {
        const session = await open(make);
        const turnId = await holdTurn(session, "r1");
        expect(await session.harness.activity({ sessionId: session.sessionId })).toEqual({
          ok: true,
          value: { kind: "running", turnId },
        });
        expect(await session.harness.abort({ sessionId: session.sessionId })).toEqual({
          ok: true,
          value: undefined,
        });
        const ended = await session.log.waitFor("turnEnded", (event) => event.turnId === turnId);
        expect(ended.outcome).toEqual({ kind: "aborted" });
        expect(await session.harness.activity({ sessionId: session.sessionId })).toEqual({
          ok: true,
          value: { kind: "idle" },
        });
      });

      it("abort on an idle session is a no-op", async () => {
        const session = await open(make);
        expect(await session.harness.abort({ sessionId: session.sessionId })).toEqual({
          ok: true,
          value: undefined,
        });
        expect(session.log.events).toEqual([]);
      });

      it("abort by interrupt: the message ends the turn and starts its own", async () => {
        const session = await open(make);
        const first = await holdTurn(session, "r1");
        session.fixture.script([textTurn("instead")]);
        const delivered = await session.harness.deliver({
          sessionId: session.sessionId,
          requestId: request("r2"),
          parts: say("stop"),
          whenBusy: "interrupt",
        });
        if (!delivered.ok || delivered.value.kind !== "started")
          throw new Error("interrupt did not start a turn");
        const { turnId } = delivered.value;
        expect(
          (await session.log.waitFor("turnEnded", (event) => event.turnId === first)).outcome,
        ).toEqual({ kind: "aborted" });
        expect(
          (await session.log.waitFor("turnEnded", (event) => event.turnId === turnId)).outcome,
        ).toEqual({ kind: "completed" });
      });
    });

    describe("required: steer", () => {
      it("steer lands in the running turn, before the rest of the reply", async () => {
        const session = await open(make);
        const turnId = await holdTurn(session, "r1");
        const steer = {
          sessionId: session.sessionId,
          requestId: request("r2"),
          parts: say("also this"),
          whenBusy: "steer",
        } as const;
        expect(await session.harness.deliver(steer)).toEqual({
          ok: true,
          value: { kind: "steered", turnId },
        });
        expect(await session.harness.deliver(steer)).toEqual({
          ok: true,
          value: { kind: "duplicate" },
        });
        session.fixture.release({ sessionId: session.sessionId });
        await session.log.waitFor("turnEnded", (event) => event.turnId === turnId);
        expect(session.log.ofType("turnStarted")).toHaveLength(1);
        expect(
          session.log.ofType("userMessage").map((event) => [event.turnId, event.requestId]),
        ).toEqual([
          [turnId, "r1"],
          [turnId, "r2"],
        ]);
        const entries = await transcriptOf(session.harness, session.sessionId);
        expect(kinds(entries)).toEqual(["user", "assistant", "user", "assistant"]);
        expect(entries[2]).toMatchObject({ parts: say("also this") });
      });
    });

    describe("required: followUp", () => {
      it("onlyWhenFree refuses a message during a turn, and takes the same one after it", async () => {
        const session = await open(make);
        await holdTurn(session, "r1");
        const message = {
          sessionId: session.sessionId,
          requestId: request("r2"),
          parts: say("later"),
          whenBusy: "followUp",
          onlyWhenFree: true,
        } as const;
        expect(await session.harness.deliver(message)).toEqual({
          ok: true,
          value: { kind: "busy" },
        });
        session.fixture.script([textTurn("done")]);
        session.fixture.release({ sessionId: session.sessionId });
        await session.log.waitFor("turnEnded");
        expect(session.log.ofType("turnStarted")).toHaveLength(1);
        expect(await session.harness.deliver(message)).toMatchObject({
          ok: true,
          value: { kind: "started" },
        });
      });

      it("followUp waits for the running turn, then starts its own, once", async () => {
        const session = await open(make);
        const first = await holdTurn(session, "r1");
        session.fixture.script([textTurn("next")]);
        const followUp = {
          sessionId: session.sessionId,
          requestId: request("r2"),
          parts: say("then this"),
          whenBusy: "followUp",
        } as const;
        expect(await session.harness.deliver(followUp)).toEqual({
          ok: true,
          value: { kind: "queued" },
        });
        expect(await session.harness.deliver(followUp)).toEqual({
          ok: true,
          value: { kind: "duplicate" },
        });
        session.fixture.release({ sessionId: session.sessionId });
        const second = await session.log.waitFor(
          "turnStarted",
          (event) => event.requestId === "r2",
        );
        await session.log.waitFor("turnEnded", (event) => event.turnId === second.turnId);
        const order = session.log.events.filter(
          (event) => event.type === "turnStarted" || event.type === "turnEnded",
        );
        expect(order.map((event) => [event.type, event.turnId])).toEqual([
          ["turnStarted", first],
          ["turnEnded", first],
          ["turnStarted", second.turnId],
          ["turnEnded", second.turnId],
        ]);
      });
    });

    describe("required: oneShot", () => {
      it("oneShot returns text or a typed failure, never throws (SC-2)", async () => {
        const { harness } = await make();
        const result = await harness.oneShot({
          system: "Name it.",
          input: "a thread",
          signal: new AbortController().signal,
        });
        const text = expect.any(String);
        const typed = expect.objectContaining({
          reason: expect.stringMatching(/^(no_small_model|failed)$/),
        });
        expect(result).toEqual(result.ok ? { ok: true, value: text } : { ok: false, error: typed });
        const aborted = await harness.oneShot({
          system: "Name it.",
          input: "a thread",
          signal: AbortSignal.abort(),
        });
        expect(aborted).toEqual({ ok: false, error: { reason: "aborted" } });
      });
    });

    describe("required: events are exhaustive", () => {
      it("events carry only known types", async () => {
        const session = await open(make);
        session.fixture.script([textTurn("x")]);
        await runTurn(session, { requestId: "r1", text: "y" });
        for (const event of session.log.events) expect(KNOWN_EVENTS).toContain(event.type);
      });
    });

    for (const capability of OPTIONAL_CAPABILITIES) {
      describe(`optional: ${capability}`, () => {
        it(`${capability} off: the grant has a reason and no method`, async (context) => {
          const { harness } = await make();
          const flag = harness.capabilities[capability];
          if (flag.on) {
            context.skip(`${capability} is on`);
            return;
          }
          expect(flag.reason, `${capability} is off without a reason`).not.toBe("");
          expect(Object.keys(flag).toSorted()).toEqual(["on", "reason"]);
        });
        const register =
          (on: boolean): Register =>
          (title, body) => {
            it(`${title}`, async (context) => {
              const fixture = await make();
              if (fixture.harness.capabilities[capability].on !== on) {
                context.skip(`${capability} is ${on ? "off" : "on"}`);
                return;
              }
              expect.hasAssertions();
              await body(async () => fixture);
            });
          };
        optional[capability](register(true), register(false));
      });
    }
  });
}

/** Registers a test that runs only when the capability is on (`when`) or off (`whenOff`). */
type Register = (
  title: string,
  body: (make: () => Promise<ContractFixture>) => Promise<void>,
) => void;

const OPTIONAL_CAPABILITIES = CAPABILITIES.filter(
  (capability): capability is OptionalCapability =>
    !REQUIRED_CAPABILITIES.some((required) => required === capability),
);

const KNOWN_EVENTS: readonly HarnessEvent["type"][] = [
  "turnStarted",
  "userMessage",
  "replyStarted",
  "replyEnded",
  "retrying",
  "textDelta",
  "thinkingDelta",
  "toolCallStarted",
  "toolCallUpdated",
  "toolCallEnded",
  "usage",
  "approvalRequested",
  "askRequested",
  "backgroundBusy",
  "backgroundProgress",
  "backgroundIdle",
  "turnEnded",
] satisfies readonly HarnessEvent["type"][];

const missing = SessionIdSchema.parse("contract-missing-session");
const unknownSession = { ok: false, error: { kind: "unknown_session" } };

function isOn<G extends { readonly on: boolean }>(
  flag: G,
): flag is Extract<G, { readonly on: true }> {
  return flag.on;
}

/** The grant's methods; throws (failing the test) when the flag is off. */
function grant<C extends OptionalCapability>(
  harness: Harness,
  capability: C,
): Extract<CapabilityGrants[C], { readonly on: true }> {
  const flag = harness.capabilities[capability];
  if (!isOn(flag)) throw new Error(`${capability} is off`);
  return flag;
}
