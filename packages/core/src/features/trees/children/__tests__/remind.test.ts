/** A child that stops without a report is reminded once; then its parent is told once. */
import type { JsonObject } from "@pi-canopy/shared/json";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptedStep, ScriptedTurn } from "@/features/harness/port/contract-fixture";
import type { ThreadRecord } from "../../records/thread-records";
import { COMMAND_WAIT_MS } from "../../sessions/node-sessions";
import {
  callTool,
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";

const turn = (...steps: ScriptedStep[]): ScriptedTurn => ({ steps, usage: null });
const HOLD: ScriptedStep = { kind: "hold" };
const REMINDER = "Your turn ended without a report";
const SILENT = "stopped without a report, also after a reminder";

let fx: NodeFixture;
beforeEach(async () => {
  fx = await createNodeFixture();
});
afterEach(() => fx.close());

const propose = (...children: JsonObject[]) =>
  callTool(fx, {
    threadId: fx.headId,
    name: "propose_children",
    callId: "propose",
    input: { children },
  });
const node = (title: string, more: JsonObject = {}): JsonObject => ({
  title,
  brief: `Do ${title}.`,
  mode: "build",
  ...more,
});

function child(title: string): ThreadRecord {
  const found = fx.records
    .listThreads({ treeId: fx.headId, archived: true })
    .find((thread) => thread.title === title);
  if (found === undefined) throw new Error(`no child ${title}`);
  return found;
}

const sessionOf = (title: string) => {
  const { sessionId } = child(title);
  if (sessionId === null) throw new Error(`${title} has no session`);
  return sessionId;
};
const countOf = (threadId: string, text: string) =>
  messagesTo(fx, threadId).filter((message) => message.includes(text)).length;
const reminders = (title: string) => countOf(child(title).id, REMINDER);
const eventually = (check: () => void) => vi.waitFor(check, { timeout: 5000 });
const started = (title: string) =>
  eventually(() => expect(messagesTo(fx, child(title).id)).toEqual([`Do ${title}.`]));

/** Settles the tree and waits until the scheduler is done with it: a wrong message would be there. */
async function settled(): Promise<void> {
  fx.nodes.scheduler.kick(fx.headId);
  await new Promise((resolve) => setTimeout(resolve, 100));
}

describe("a child that stops without a report", () => {
  it.each([
    ["build", node("a")],
    ["lead", node("a", { mode: "discuss", lead: true })],
  ])("reminds a %s child once, then tells the parent once", async (_role, a) => {
    await propose(a);
    await eventually(() => expect(countOf(fx.headId, SILENT)).toBe(1));
    await settled();
    expect(reminders("a")).toBe(1);
    expect(countOf(fx.headId, SILENT)).toBe(1);
    expect(child("a").lifecycle).toBe("active");
  });

  it("waits for a command it left running, but not for one that never ends", async () => {
    fx.fake.script([turn(HOLD)]);
    await propose(node("a"));
    await started("a");
    fx.fake.setCommandAges({ sessionId: sessionOf("a"), ages: [2 * COMMAND_WAIT_MS, 1000] });
    fx.fake.release({ sessionId: sessionOf("a") });
    await settled();
    expect(reminders("a")).toBe(0);
    expect(countOf(fx.headId, SILENT)).toBe(0);
    // The short one ended; the dev server beside it is no excuse.
    fx.fake.setCommandAges({ sessionId: sessionOf("a"), ages: [2 * COMMAND_WAIT_MS] });
    await settled();
    await eventually(() => expect(reminders("a")).toBe(1));
  });

  it("starts over when its brief changes", async () => {
    await propose(node("a"));
    await eventually(() => expect(countOf(fx.headId, SILENT)).toBe(1));
    await callTool(fx, {
      threadId: fx.headId,
      name: "update_node",
      callId: "update",
      input: { threadId: "a", brief: "Do more." },
    });
    await eventually(() => expect(countOf(fx.headId, SILENT)).toBe(2));
    expect(reminders("a")).toBe(2);
  });

  it("does not remind a discuss child", async () => {
    await propose(node("a", { mode: "discuss" }));
    await started("a");
    await settled();
    expect(messagesTo(fx, child("a").id)).toHaveLength(1);
  });

  it("does not remind a child whose turn was aborted, also after a restart", async () => {
    fx.fake.script([turn(HOLD)]);
    await propose(node("a"));
    await started("a");
    await fx.fake.abort({ sessionId: sessionOf("a") });
    await settled();
    expect(reminders("a")).toBe(0);

    await fx.nodes.stop();
    const after = await fx.restart();
    after.nodes.start();
    await eventually(() => expect(after.attached).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(reminders("a")).toBe(0);
  });

  it.each([
    ["build", node("a")],
    ["discuss", node("a", { mode: "discuss" })],
  ])("reminds a %s child its step limit stopped, then tells the parent", async (_role, a) => {
    fx.fake.script([turn(HOLD), turn(HOLD)]);
    await propose(a);
    await started("a");
    await fx.fake.cut({ sessionId: sessionOf("a"), by: "limit" });
    await eventually(() => expect(reminders("a")).toBe(1));
    expect(countOf(fx.headId, SILENT)).toBe(0);
    await fx.fake.cut({ sessionId: sessionOf("a"), by: "limit" });
    await eventually(() => expect(countOf(fx.headId, SILENT)).toBe(1));
    await settled();
    expect(reminders("a")).toBe(1);
  });

  it("waits for background work before it reminds", async () => {
    fx.fake.script([
      turn({ kind: "background", runId: "bg-1", runKind: "subagent", label: "Review" }),
    ]);
    await propose(node("a"));
    await started("a");
    await settled();
    expect(reminders("a")).toBe(0);
    fx.fake.finishBackground({ sessionId: sessionOf("a"), runId: "bg-1" });
    await eventually(() => expect(reminders("a")).toBe(1));
  });

  it("does not remind a lead whose children are open", async () => {
    fx.fake.script([turn(HOLD), turn(HOLD)]);
    await propose(node("lead", { mode: "discuss", lead: true }));
    await started("lead");
    await callTool(fx, {
      threadId: child("lead").id,
      name: "propose_children",
      callId: "below",
      input: { children: [node("leaf")] },
    });
    await started("leaf");
    fx.fake.release({ sessionId: sessionOf("lead") });
    await settled();
    expect(reminders("lead")).toBe(0);
  });
});

describe("a restarted server", () => {
  it("attaches the children that had not reported and reminds the quiet ones", async () => {
    fx.fake.script([turn(HOLD), turn(HOLD)]);
    await propose(node("a"), node("talk", { mode: "discuss" }));
    await started("a");
    await started("talk");
    await fx.nodes.stop();

    const after = await fx.restart();
    after.nodes.start();
    await eventually(() => {
      const attached = after.attached.mock.calls.map(([request]) => request.sessionId);
      expect(attached).toEqual(expect.arrayContaining([sessionOf("a"), sessionOf("talk")]));
    });
    await eventually(() => expect(reminders("a")).toBe(1));
    // Both were cut off, so both go on first; only `a` owes a report.
    expect(messagesTo(fx, child("a").id)[1]).toContain("Go on where you were");
    expect(messagesTo(fx, child("talk").id)).toEqual([
      "Do talk.",
      expect.stringContaining("Go on where you were"),
    ]);
  });
});
