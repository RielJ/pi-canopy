/** The guard on real pi's own tools: what asks the user, and what ends the wait for an answer. */
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { type ReleaseChoice, releaseFromDir } from "@pi-canopy/host/protocol/release";
import { afterAll, expect, it, vi } from "vitest";
import type { ApprovalDecision } from "../../port/capabilities";
import { writesIn } from "../../port/contract-fixture";
import { EventLog } from "../../port/event-log";
import type { Harness, SessionGuard } from "../../port/harness";
import { RequestIdSchema, type SessionId } from "../../port/ids";
import { disposePiFixtures, piContractFixture } from "./pi-contract-fixture";

/** Each test starts real host processes. */
vi.setConfig({ testTimeout: 60_000 });
const releases: string[] = [];
afterAll(async () => {
  await disposePiFixtures();
  for (const path of releases) rmSync(path, { recursive: true, force: true });
}, 60_000);

type Call = readonly [name: "read" | "write" | "bash", args: Record<string, string>];

const WRITE_OUTSIDE: Call = ["write", { path: "../outside.txt", content: "hi" }];

/** A session on pi's own tools. `run` starts a turn that makes the calls one after another. */
async function open(
  guard?: (cwd: string) => SessionGuard,
  options: { readonly homeInTemp?: boolean; readonly release?: ReleaseChoice } = {},
) {
  const fixture = piContractFixture({ realTools: true, ...options });
  const { harness, cwd, root } = fixture;
  const started = await harness.start({
    cwd,
    systemPrompt: "",
    tools: [],
    guard: (guard ?? writesIn)(cwd),
    process: "shared",
  });
  if (!started.ok) throw new Error(started.error.reason);
  const sessionId = started.value;
  let turns = 0;
  const run = async (on: Harness, calls: readonly Call[]) => {
    turns += 1;
    fixture.script([
      {
        steps: calls.map(([name, args]) => ({
          kind: "toolCall",
          name,
          toolKind: "other",
          paths: [],
          args,
          output: "",
        })),
        usage: null,
      },
    ]);
    await on.deliver({
      sessionId,
      requestId: RequestIdSchema.parse(`r${turns}`),
      parts: [{ type: "text", markdown: "go" }],
      whenBusy: "followUp",
    });
  };
  return {
    fixture,
    harness,
    cwd,
    sessionId,
    outside: join(root, "outside.txt"),
    log: new EventLog({ harness, sessionId }),
    run,
  };
}

function decide(
  harness: Harness,
  args: { sessionId: SessionId; callId: string; decision: ApprovalDecision },
) {
  const { toolApprovals } = harness.capabilities;
  if (!toolApprovals.on) throw new Error("toolApprovals is off");
  return toolApprovals.resolveApproval(args);
}

it("writes outside the folder once approved; a denial gives the model the user's reason", async () => {
  const { harness, sessionId, outside, log, run } = await open();
  await run(harness, [WRITE_OUTSIDE]);
  const asked = await log.waitFor("approvalRequested");
  expect(asked.reason).toContain("outside.txt, outside the node's worktree");
  expect(existsSync(outside)).toBe(false);
  await decide(harness, {
    sessionId,
    callId: asked.call.id,
    decision: { kind: "deny", reason: "Keep it in the repo." },
  });
  const denied = await log.waitFor("toolCallEnded");
  expect(denied.call.status).toBe("error");
  expect(denied.call.result?.text).toContain("Keep it in the repo.");
  await log.waitFor("turnEnded");
  expect(existsSync(outside)).toBe(false);

  await run(harness, [WRITE_OUTSIDE]);
  const again = await log.waitFor("approvalRequested", ({ call }) => call.id !== asked.call.id);
  await decide(harness, { sessionId, callId: again.call.id, decision: { kind: "approve" } });
  await log.waitFor("toolCallEnded", ({ call }) => call.id === again.call.id);
  expect(existsSync(outside)).toBe(true);
});

it("a session that slept opens in the folder its project moved to, after a restart too", async () => {
  const { fixture, harness, sessionId, cwd, log, run } = await open();
  await run(harness, [["write", { path: "one.txt", content: "1" }]]);
  await log.waitFor("turnEnded");
  const moveTo = async (on: Harness, from: string, to: string) => {
    await on.sleep({ sessionId });
    renameSync(from, to);
    await on.attach({ sessionId, tools: [], guard: writesIn(to), process: "shared" });
  };
  const second = `${cwd}-second`;
  await moveTo(harness, cwd, second);
  await run(harness, [["write", { path: "two.txt", content: "2" }]]);
  await log.waitFor("toolCallEnded", ({ call }) => call.paths.includes("two.txt"));
  await vi.waitFor(async () => expect((await harness.sleep({ sessionId })).ok).toBe(true));
  expect(existsSync(join(second, "two.txt"))).toBe(true);

  const after = await fixture.restart();
  const third = `${cwd}-third`;
  await moveTo(after, second, third);
  const afterLog = new EventLog({ harness: after, sessionId });
  await run(after, [["write", { path: "three.txt", content: "3" }]]);
  await afterLog.waitFor("turnEnded");
  expect(existsSync(join(third, "three.txt"))).toBe(true);
  expect(existsSync(cwd)).toBe(false);
});

it("stopping the turn ends the wait, and the call does not run", async () => {
  const { harness, sessionId, outside, log, run } = await open();
  await run(harness, [WRITE_OUTSIDE]);
  const { call } = await log.waitFor("approvalRequested");
  await harness.abort({ sessionId });
  expect((await log.waitFor("turnEnded")).outcome.kind).toBe("aborted");
  expect(
    await decide(harness, { sessionId, callId: call.id, decision: { kind: "approve" } }),
  ).toEqual({ ok: false, error: { kind: "not_pending" } });
  expect(existsSync(outside)).toBe(false);
});

it("a call that waits over a server restart asks the new server, and runs once approved", async () => {
  const { fixture, harness, sessionId, cwd, outside, log, run } = await open();
  await run(harness, [WRITE_OUTSIDE]);
  const before = await log.waitFor("approvalRequested");
  const after = await fixture.restart();
  await after.attach({ sessionId, tools: [], guard: writesIn(cwd), process: "shared" });
  const afterLog = new EventLog({ harness: after, sessionId });
  const again = await afterLog.waitFor("approvalRequested");
  expect(again).toMatchObject({ turnId: before.turnId, call: { id: before.call.id } });
  expect(existsSync(outside)).toBe(false);
  await decide(after, { sessionId, callId: again.call.id, decision: { kind: "approve" } });
  await afterLog.waitFor("turnEnded");
  expect(existsSync(outside)).toBe(true);
});

it("discarding the session ends the wait, and the call does not run", async () => {
  const { harness, sessionId, outside, log, run } = await open();
  await run(harness, [WRITE_OUTSIDE]);
  await log.waitFor("approvalRequested");
  expect(await harness.discard({ sessionId })).toEqual({ ok: true, value: undefined });
  expect(existsSync(outside)).toBe(false);
});

it("reads a project skill without asking, and asks for the rest of pi's agent folder", async () => {
  const { fixture, harness, sessionId, cwd, log, run } = await open(
    (folder) => writesIn(join(folder, "work")),
    { homeInTemp: true },
  );
  const agentDir = join(fixture.root, "agent");
  const skills = [join(agentDir, "skills"), join(cwd, ".pi", "skills")];
  for (const folder of skills) {
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, "SKILL.md"), "a skill");
  }
  await run(harness, [
    ...skills.map((folder): Call => ["read", { path: join(folder, "SKILL.md") }]),
    ["read", { path: join(agentDir, "settings.json") }],
  ]);
  const { call } = await log.waitFor("approvalRequested");
  expect(call.args).toMatchObject({ path: join(agentDir, "settings.json") });
  await decide(harness, { sessionId, callId: call.id, decision: { kind: "deny", reason: "No." } });
  await log.waitFor("turnEnded");
  expect(log.ofType("approvalRequested")).toHaveLength(1);
  const read = log.ofType("toolCallEnded").filter((event) => event.call.id !== call.id);
  expect(read.map((event) => event.call.result?.text)).toEqual(["a skill", "a skill"]);
});

it("refuses canopy's folders and pi's credentials without asking, but not the node's own worktree or pi's docs", async () => {
  const own = (cwd: string) => join(cwd, "..", "data", "worktrees", "t1", "own");
  const { fixture, harness, cwd, log, run } = await open((folder) => writesIn(own(folder)));
  const worktree = own(cwd);
  mkdirSync(worktree, { recursive: true });
  const auth = join(fixture.root, "agent", "auth.json");
  writeFileSync(auth, "{}");
  const inData = join(fixture.root, "data", "stolen.txt");
  const mine = join(worktree, "a.txt");
  // The calls run side by side, so nothing reads the file another call writes.
  const saved = join(worktree, "b.txt");
  writeFileSync(saved, "mine");
  const docs = join(fixture.root, "data", "pi-runtime", "1.0.0", "docs");
  mkdirSync(docs, { recursive: true });
  writeFileSync(join(docs, "sdk.md"), "pi's docs");
  await run(harness, [
    ["bash", { command: `cat ${auth}` }],
    ["read", { path: auth }],
    ["write", { path: inData, content: "x" }],
    ["write", { path: mine, content: "mine" }],
    ["bash", { command: `cat ${saved}` }],
    ["read", { path: join(docs, "sdk.md") }],
  ]);
  await log.waitFor("turnEnded");
  expect(log.ofType("approvalRequested")).toEqual([]);
  const ended = log.ofType("toolCallEnded").map(({ call }) => call);
  const refusedPaths = [auth, auth, inData];
  for (const [index, path] of refusedPaths.entries()) {
    expect(ended[index]?.status).toBe("error");
    expect(ended[index]?.result?.text).toContain(`${path} is protected`);
  }
  expect(ended.slice(3).map((call) => call.status)).not.toContain("error");
  // `cat` can end after the last read.
  const texts = ended.slice(3).map((call) => call.result?.text.trim());
  expect(texts).toEqual(expect.arrayContaining(["mine", "pi's docs"]));
  expect(existsSync(inData)).toBe(false);
});

it("sends a write in a temp folder to the scratch folder, and reads there, without asking", async () => {
  const { cwd, outside, log, run, harness } = await open((folder) => ({
    ...writesIn(folder),
    scratch: { checkout: folder },
  }));
  const output = `${outside}.log`;
  writeFileSync(output, "a long output");
  await run(harness, [
    WRITE_OUTSIDE,
    ["read", { path: output }],
    ["write", { path: ".pi/canopy/tmp/x.txt", content: "hi" }],
  ]);
  await log.waitFor("turnEnded");
  expect(log.ofType("approvalRequested")).toEqual([]);
  // The calls run side by side, so they end in any order.
  const ended = log.ofType("toolCallEnded").map(({ call }) => call);
  const refused = ended.find((call) => call.status === "error");
  const read = ended.find((call) => call.name === "read");
  expect(refused?.status).toBe("error");
  expect(refused?.result?.text).toContain(join(cwd, ".pi/canopy/tmp"));
  expect(read?.result?.text).toContain("a long output");
  expect(existsSync(outside)).toBe(false);
  expect(existsSync(join(cwd, ".pi/canopy/tmp/x.txt"))).toBe(true);
});

/** A release folder like the one pi's installer makes, holding the SDK canopy ships. */
function installedRelease(): ReleaseChoice {
  const releaseDir = mkdtempSync(join(tmpdir(), "pr-"));
  releases.push(releaseDir);
  const host = fileURLToPath(new URL("../../../../../../host", import.meta.url));
  const sdk = join("node_modules", "@earendil-works", "pi-coding-agent");
  mkdirSync(join(releaseDir, "node_modules", "@earendil-works"), { recursive: true });
  symlinkSync(realpathSync(join(host, sdk)), join(releaseDir, sdk));
  return releaseFromDir(releaseDir);
}

it("a host on a snapshot of an installed pi keeps the session's folders", async () => {
  const release = installedRelease();
  expect(release.source).toBe("installed");
  const { fixture, cwd, outside, log, run, harness } = await open(
    (folder) => ({
      ...writesIn(folder),
      scratch: { checkout: folder },
      shared: { checkout: folder, name: "tree1" },
    }),
    { release },
  );
  await run(harness, [
    ["write", { path: ".pi/canopy/shared/tree1/x.txt", content: "hi" }],
    WRITE_OUTSIDE,
  ]);
  await log.waitFor("turnEnded");
  const snapshot = join(fixture.root, "data", "pi-runtime", release.version);
  expect(existsSync(join(snapshot, ".canopy-snapshot-complete"))).toBe(true);
  expect(log.ofType("approvalRequested")).toEqual([]);
  expect(readFileSync(join(cwd, ".pi/canopy/shared/tree1/x.txt"), "utf8")).toBe("hi");
  expect(readFileSync(join(cwd, ".pi/canopy/shared/.gitignore"), "utf8")).toBe("*\n");
  const refused = log.ofType("toolCallEnded").find(({ call }) => call.status === "error");
  expect(refused?.call.result?.text).toContain(join(cwd, ".pi/canopy/tmp"));
  expect(existsSync(outside)).toBe(false);
});

it("tells while a heavy command waits for other work on the machine", async () => {
  const { fixture, harness, sessionId, log, run } = await open();
  // Another host's `quiet` lock. Its date lies ahead, so it does not go stale during the test.
  const lock = join(fixture.root, "agent/state/canopy-slots/quiet.lock");
  mkdirSync(lock, { recursive: true });
  const ahead = new Date(Date.now() + 120_000);
  utimesSync(lock, ahead, ahead);
  const activity = async () => {
    const read = await harness.activity({ sessionId });
    return read.ok ? read.value : undefined;
  };

  await run(harness, [["bash", { command: "timeout 5 tsc --version || true" }]]);
  await log.waitFor("queueChanged");
  expect(await activity()).toMatchObject({ kind: "running", isQueued: true });
  rmSync(lock, { recursive: true });
  await log.waitFor("toolCallEnded");
  await log.waitFor("turnEnded");
  expect(log.ofType("queueChanged")).toHaveLength(2);
  expect(await activity()).toEqual({ kind: "idle" });
});

it("a new guard applies to a live session, and to one taken back after a restart", async () => {
  const { fixture, harness, sessionId, cwd, log, run } = await open();
  const readOnly: SessionGuard = { folder: cwd, writes: false };
  await harness.attach({ sessionId, tools: [], guard: readOnly, process: "shared" });
  await run(harness, [["write", { path: "a.txt", content: "a" }]]);
  await log.waitFor("turnEnded");
  expect(log.ofType("approvalRequested")).toEqual([]);
  expect(existsSync(join(cwd, "a.txt"))).toBe(false);

  const after = await fixture.restart();
  await after.attach({ sessionId, tools: [], guard: writesIn(cwd), process: "shared" });
  const afterLog = new EventLog({ harness: after, sessionId });
  await run(after, [["write", { path: "a.txt", content: "a" }]]);
  await afterLog.waitFor("turnEnded");
  expect(existsSync(join(cwd, "a.txt"))).toBe(true);
});
