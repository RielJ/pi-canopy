/** A child that reports is done once its turn, its background work and its own children are. */
import { existsSync } from "node:fs";
import type { JsonObject } from "@pi-canopy/shared/json";
import { DEFAULT_BUILD_CAP } from "@pi-canopy/shared/settings/project-settings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptedStep, ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { RequestIdSchema, type SessionId } from "@/features/harness/port/ids";
import type { ThreadRecord } from "../../records/thread-records";
import {
  callTool,
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";

const turn = (...steps: ScriptedStep[]): ScriptedTurn => ({ steps, usage: null });
const HOLD: ScriptedStep = { kind: "hold" };
const BACKGROUND: ScriptedStep = {
  kind: "background",
  runId: "bg-1",
  runKind: "subagent",
  label: "Review",
};
const report = (text: string, more: JsonObject = {}): ScriptedStep => ({
  kind: "toolCall",
  name: "report",
  toolKind: "other",
  paths: [],
  args: { result: "done", text, ...more },
  output: "",
});

let fx: NodeFixture;
beforeEach(async () => {
  fx = await createNodeFixture();
});
afterEach(() => fx.close());

const propose = (children: JsonObject[], threadId = fx.headId) =>
  callTool(fx, { threadId, name: "propose_children", callId: "propose", input: { children } });

const talk = (title: string, more: JsonObject = {}): JsonObject => ({
  title,
  brief: `Do ${title}.`,
  mode: "discuss",
  ...more,
});

function child(title: string): ThreadRecord {
  const found = fx.records
    .listThreads({ treeId: fx.headId, archived: true })
    .find((thread) => thread.title === title);
  if (found === undefined) throw new Error(`no child ${title}`);
  return found;
}

function sessionOf(title: string): SessionId {
  const { sessionId } = child(title);
  if (sessionId === null) throw new Error(`${title} has no session`);
  return sessionId;
}

const state = (title: string) => child(title).lifecycle;
const becomes = (title: string, lifecycle: ThreadRecord["lifecycle"]) =>
  vi.waitFor(() => expect(state(title)).toBe(lifecycle));

/** Long enough for a wrong settle to have happened: everything on the fake runs on microtasks. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 30));

describe("a blocked report", () => {
  const blocked = (text: string) => report(text, { result: "blocked", notChecked: ["The tests"] });

  it("starts nothing that waits, tells the parent, and is finished by a later done report", async () => {
    fx.fake.script([turn(blocked("No API key."))]);
    await propose([talk("a"), talk("b", { dependsOn: [0] })]);
    await vi.waitFor(() => expect(messagesTo(fx, fx.headId)).toHaveLength(1));
    await pause();
    expect([state("a"), state("b")]).toEqual(["active", "draft"]);
    const [told = ""] = messagesTo(fx, fx.headId);
    expect(told.split("\n")[0]).toBe(`[blocked report from #2 "a" (${child("a").id})]`);
    expect(told).toContain("No API key.\n\nNot checked:\n\n- The tests");
    // It is not told to report: it did.
    expect(messagesTo(fx, child("a").id)).toHaveLength(1);

    fx.fake.script([turn(report("Did a.", { notChecked: ["Windows"] }), HOLD), turn(HOLD)]);
    fx.nodes.outbox.post({ key: "help", threadId: child("a").id, text: "The key is in .env." });
    await fx.nodes.outbox.flush(fx.headId);
    await vi.waitFor(() => expect(child("a").report).toBe("Did a."));
    fx.fake.release({ sessionId: sessionOf("a") });
    await becomes("a", "completed");
    await vi.waitFor(() =>
      expect(messagesTo(fx, child("b").id).join()).toContain("Did a.\n\nNot checked:\n\n- Windows"),
    );
  });

  it("no longer stands once a message reached the node, so silence is a missing report", async () => {
    fx.fake.script([turn(blocked("No API key."))]);
    await propose([{ title: "a", brief: "Do a.", mode: "build", owns: ["a"] }]);
    await vi.waitFor(() => expect(messagesTo(fx, fx.headId)).toHaveLength(1));
    await pause();
    expect(child("a").reportedAt).not.toBeNull();

    fx.fake.script([turn({ kind: "text", text: "Hm." }), turn(HOLD)]);
    fx.nodes.outbox.post({ key: "help", threadId: child("a").id, text: "Try again." });
    await fx.nodes.outbox.flush(fx.headId);
    await vi.waitFor(() =>
      expect(messagesTo(fx, child("a").id).at(-1)).toContain("ended without a report"),
    );
    expect(child("a")).toMatchObject({ lifecycle: "active", reportedAt: null });
  });

  it("gives its place in the running limit to the next child", async () => {
    const titles = Array.from({ length: DEFAULT_BUILD_CAP + 1 }, (_, at) => `n${at}`);
    fx.fake.script([turn(blocked("Stuck.")), ...titles.map(() => turn(HOLD))]);
    await propose(titles.map((title) => talk(title)));
    await becomes(`n${DEFAULT_BUILD_CAP}`, "active");
    expect(titles.map(state)).toEqual(titles.map(() => "active"));
  });
});

describe("report", () => {
  it("reaches the parent with what the brief asked for at the end", async () => {
    fx.fake.script([turn(report("Did a."))]);
    await propose([talk("a", { doneWhen: ["Tests pass"] })]);
    await vi.waitFor(() =>
      expect(messagesTo(fx, fx.headId).join()).toContain(
        "Did a.\n\nIts brief asked for this at the end:\n\n- Tests pass",
      ),
    );
  });

  it("keeps a child open while background work runs, then settles it and starts the next", async () => {
    fx.fake.script([
      turn(BACKGROUND, report("Did **a**."), HOLD),
      turn({ kind: "text", text: "Read it." }),
      turn(HOLD),
    ]);
    await propose([talk("a"), talk("b", { dependsOn: [0] })]);

    await vi.waitFor(() =>
      expect(messagesTo(fx, fx.headId)).toEqual([
        `[report from #${child("a").number} "a" (${child("a").id})]\n\nDid **a**.`,
      ]),
    );
    fx.fake.release({ sessionId: sessionOf("a") });
    await vi.waitFor(async () =>
      expect(await fx.fake.activity({ sessionId: sessionOf("a") })).toMatchObject({
        value: { kind: "background" },
      }),
    );
    await pause();
    expect([state("a"), state("b")]).toEqual(["active", "draft"]);

    fx.fake.finishBackground({ sessionId: sessionOf("a"), runId: "bg-1" });
    await becomes("a", "completed");
    expect(state("b")).toBe("active");
    // It gets the report of the node it waited for with its brief.
    await vi.waitFor(() =>
      expect(messagesTo(fx, child("b").id)).toEqual([
        `Do b.\n\n[canopy] What the nodes you build on reported:\n\n#2 "a" (${child("a").id}):\n\nDid **a**.`,
      ]),
    );
  });

  it("settles a child whose turn ended during a compaction once that ends", async () => {
    fx.fake.script([turn(report("Did a."), HOLD)]);
    await propose([talk("a")]);
    await vi.waitFor(() => expect(child("a").reportedAt).not.toBeNull());
    const sessionId = sessionOf("a");
    fx.fake.startCompaction({ sessionId });
    fx.fake.release({ sessionId });
    await vi.waitFor(async () =>
      expect(await fx.fake.activity({ sessionId })).toMatchObject({
        value: { kind: "compacting" },
      }),
    );
    await pause();
    expect(state("a")).toBe("active");

    fx.fake.release({ sessionId });
    await becomes("a", "completed");
  });

  it("leaves a child that ends its turn without a report open", async () => {
    fx.fake.script([turn({ kind: "text", text: "Hm." })]);
    await propose([talk("a")]);
    await vi.waitFor(() => expect(messagesTo(fx, child("a").id)).toHaveLength(1));
    await pause();
    expect(state("a")).toBe("active");
  });

  it("keeps a lead that reported open until its own children are done", async () => {
    fx.fake.script([turn(HOLD), turn(HOLD)]);
    await propose([talk("lead", { lead: true })]);
    await vi.waitFor(() => expect(messagesTo(fx, child("lead").id)).toHaveLength(1));
    await propose([talk("leaf")], child("lead").id);
    await vi.waitFor(() => expect(messagesTo(fx, child("leaf").id)).toHaveLength(1));
    const say = (title: string) =>
      callTool(fx, {
        threadId: child(title).id,
        name: "report",
        callId: `report-${title}`,
        input: { result: "done", text: `${title} is done.` },
      });
    await say("lead");
    fx.fake.release({ sessionId: sessionOf("lead") });
    await pause();
    expect(state("lead")).toBe("active");

    await say("leaf");
    fx.fake.release({ sessionId: sessionOf("leaf") });
    await becomes("leaf", "completed");
    await becomes("lead", "completed");
    expect(messagesTo(fx, child("lead").id)[1]).toContain("leaf is done.");
  });

  it("needs a new report when the brief of a node that reported changes", async () => {
    fx.fake.script([turn(report("Done."), HOLD)]);
    await propose([talk("a")]);
    await vi.waitFor(() => expect(child("a").reportedAt).not.toBeNull());
    await callTool(fx, {
      threadId: fx.headId,
      name: "update_node",
      callId: "update",
      input: { threadId: "a", brief: "Do more." },
    });
    fx.fake.release({ sessionId: sessionOf("a") });
    await vi.waitFor(() => expect(messagesTo(fx, child("a").id)).toHaveLength(2));
    await pause();
    expect(state("a")).toBe("active");
  });

  it("needs a new report when it reported before the changed brief reached it", async () => {
    fx.fake.script([turn(HOLD, report("Did the old brief."), HOLD), turn(HOLD)]);
    await propose([talk("a")]);
    await vi.waitFor(() => expect(messagesTo(fx, child("a").id)).toHaveLength(1));
    await callTool(fx, {
      threadId: fx.headId,
      name: "update_node",
      callId: "update",
      input: { threadId: "a", brief: "Do more." },
    });
    // Its turn still runs, so the new brief waits while it reports on the old one.
    fx.fake.release({ sessionId: sessionOf("a") });
    await vi.waitFor(() => expect(child("a").report).toBe("Did the old brief."));
    fx.fake.release({ sessionId: sessionOf("a") });
    await vi.waitFor(() => expect(messagesTo(fx, child("a").id)).toHaveLength(2));
    fx.fake.release({ sessionId: sessionOf("a") });
    await pause();
    expect(child("a")).toMatchObject({ lifecycle: "active", reportedAt: null });
  });

  it("needs a new report when the user stops it before the changed brief reached it", async () => {
    fx.fake.script([turn(HOLD, report("Did the old brief."), HOLD)]);
    await propose([talk("a")]);
    await vi.waitFor(() => expect(messagesTo(fx, child("a").id)).toHaveLength(1));
    await callTool(fx, {
      threadId: fx.headId,
      name: "update_node",
      callId: "update",
      input: { threadId: "a", brief: "Do more." },
    });
    fx.fake.release({ sessionId: sessionOf("a") });
    await vi.waitFor(() => expect(child("a").report).toBe("Did the old brief."));
    await fx.nodes.sessions.stopRun(child("a").id);
    await pause();
    expect(child("a")).toMatchObject({ lifecycle: "active", reportedAt: null });
    expect(messagesTo(fx, child("a").id)).toHaveLength(1);

    // Nothing goes before a slash command, so its turn can report without the new brief too.
    // Its parent reads the first report in a turn of its own, from the same script.
    await vi.waitFor(() => expect(messagesTo(fx, fx.headId)).toHaveLength(1));
    fx.fake.script([turn(report("Committed.")), turn(HOLD), turn(HOLD)]);
    await fx.nodes.outbox.deliver(child("a").id, {
      requestId: RequestIdSchema.parse("typed"),
      parts: [{ type: "text", markdown: "/skill:commit" }],
      whenBusy: "followUp",
    });
    await vi.waitFor(() => expect(messagesTo(fx, child("a").id).at(-1)).toContain("Do more."));
    await pause();
    expect(child("a")).toMatchObject({ lifecycle: "active", reportedAt: null });
  });

  it("keeps a child that reported open while its session cannot be reached", async () => {
    fx.fake.script([turn(report("Done."), HOLD)]);
    await propose([talk("a")]);
    await vi.waitFor(() => expect(child("a").reportedAt).not.toBeNull());
    await fx.nodes.stop();
    const after = await fx.restart();
    // Every attach, because the cut turn's recovery tries one before the settling does.
    after.attached.mockResolvedValue({ ok: false, error: { kind: "unknown_session" } });
    after.nodes.start();
    await vi.waitFor(() => expect(after.attached).toHaveBeenCalled());
    await pause();
    expect(state("a")).toBe("active");
    // Back to the real attach.
    after.attached.mockReset();
    after.nodes.scheduler.kick(fx.headId);
    await becomes("a", "completed");
  });

  it("settles after a restart a child that reported before it", async () => {
    fx.fake.script([turn(report("Done."), HOLD)]);
    await propose([talk("a")]);
    await vi.waitFor(() => expect(child("a").reportedAt).not.toBeNull());
    await fx.nodes.stop();
    expect(state("a")).toBe("active");
    const after = await fx.restart();
    after.nodes.start();
    await becomes("a", "completed");
  });

  it("does not make a finished child's removed worktree again after a restart (F232)", async () => {
    fx.fake.script([turn(report("Done."))]);
    await propose([{ title: "a", brief: "Do a.", mode: "build", owns: ["a"] }]);
    await becomes("a", "completed");
    const { id, worktreePath: path } = child("a");
    if (path === null) throw new Error("a has no worktree");
    await fx.nodes.stop();
    // As the cleanup leaves it, while the harness still holds the session.
    fx.repo.git("worktree", "remove", "--force", path);
    fx.worktreeRecords.markRemoved({ threadId: id, kind: "edit", at: fx.clock.now });
    fx.records.updateThread({ id, patch: { worktreePath: null } });

    const after = await fx.restart();
    vi.spyOn(after.fake, "isHeld").mockResolvedValue(true);
    after.nodes.start();
    // Attached, so it can be put to sleep.
    await vi.waitFor(() => expect(after.nodes.sessions.attached()).toContain(id));
    await pause();
    expect(child("a").worktreePath).toBeNull();
    expect(existsSync(path)).toBe(false);

    // Its next message needs the folder.
    expect((await after.nodes.sessions.sessionForTurn(id)).ok).toBe(true);
    expect(child("a").worktreePath).toBe(path);
    expect(existsSync(path)).toBe(true);
  });
});
