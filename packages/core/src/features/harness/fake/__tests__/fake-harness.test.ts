import type { UserPart } from "@pi-canopy/shared/transcript/transcript-parts";
import { describe, expect, it } from "vitest";
import { EventLog } from "../../port/event-log";
import { writesIn } from "../../port/contract-fixture";
import { RequestIdSchema, type SessionId } from "../../port/ids";
import { FakeHarness, type FakeHarnessOptions } from "../fake-harness";

const say = (markdown: string): UserPart[] => [{ type: "text", markdown }];
const request = (id: string) => RequestIdSchema.parse(id);

async function started(options?: FakeHarnessOptions) {
  const harness = new FakeHarness(options);
  const result = await harness.start({
    cwd: "/repo",
    systemPrompt: "You are a node.",
    tools: [],
    guard: writesIn("/repo"),
    process: "shared",
  });
  if (!result.ok) throw new Error("start failed");
  const sessionId: SessionId = result.value;
  return { harness, sessionId, log: new EventLog({ harness, sessionId }) };
}

describe("FakeHarness", () => {
  it("plays a scripted turn into events and transcript", async () => {
    const { harness, sessionId, log } = await started();
    harness.script([
      {
        steps: [
          { kind: "thinking", text: "Look first." },
          {
            kind: "toolCall",
            name: "read",
            toolKind: "read",
            paths: ["src/a.ts"],
            args: { path: "src/a.ts" },
            output: "export {}",
          },
          { kind: "text", text: "Done." },
        ],
        usage: { model: "fake", input: 10, output: 5, cacheRead: null, cacheWrite: null },
      },
    ]);

    const delivered = await harness.deliver({
      sessionId,
      requestId: request("r1"),
      parts: say("read a"),
      whenBusy: "steer",
    });
    expect(delivered).toMatchObject({ ok: true, value: { kind: "started" } });
    await log.waitFor("turnEnded");

    expect(log.events.map((event) => event.type)).toEqual([
      "turnStarted",
      "userMessage",
      "replyStarted",
      "thinkingDelta",
      "toolCallStarted",
      "toolCallUpdated",
      "toolCallEnded",
      "textDelta",
      "replyEnded",
      "usage",
      "turnEnded",
    ]);
    const ended = log.ofType("toolCallEnded")[0];
    expect(ended?.call).toMatchObject({ kind: "read", paths: ["src/a.ts"], status: "done" });

    const transcript = await harness.transcript({ sessionId });
    if (!transcript.ok) throw new Error("no transcript");
    expect(transcript.value.map((entry) => entry.kind)).toEqual(["user", "assistant", "usage"]);
    expect(await harness.activity({ sessionId })).toEqual({ ok: true, value: { kind: "idle" } });
  });

  it("puts a steer after the current step and before the rest of the reply", async () => {
    const { harness, sessionId, log } = await started();
    harness.script([
      {
        steps: [{ kind: "text", text: "one" }, { kind: "hold" }, { kind: "text", text: "two" }],
        usage: null,
      },
    ]);
    await harness.deliver({
      sessionId,
      requestId: request("r1"),
      parts: say("go"),
      whenBusy: "steer",
    });
    await log.waitFor("textDelta");

    const steer = await harness.deliver({
      sessionId,
      requestId: request("r2"),
      parts: say("also"),
      whenBusy: "steer",
    });
    expect(steer).toMatchObject({ ok: true, value: { kind: "steered" } });
    harness.release({ sessionId });
    await log.waitFor("turnEnded");

    const transcript = await harness.transcript({ sessionId });
    if (!transcript.ok) throw new Error("no transcript");
    expect(transcript.value.map((entry) => entry.kind)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    expect(transcript.value[2]).toMatchObject({ parts: say("also") });
    expect(transcript.value[3]).toMatchObject({ parts: [{ type: "text", markdown: "two" }] });
  });

  it("aborts a held turn and drops its queued follow-up", async () => {
    const { harness, sessionId, log } = await started();
    harness.script([{ steps: [{ kind: "hold" }], usage: null }]);
    await harness.deliver({
      sessionId,
      requestId: request("r1"),
      parts: say("go"),
      whenBusy: "steer",
    });
    const queued = await harness.deliver({
      sessionId,
      requestId: request("r2"),
      parts: say("later"),
      whenBusy: "followUp",
    });
    expect(queued).toEqual({ ok: true, value: { kind: "queued" } });

    expect(await harness.abort({ sessionId })).toEqual({ ok: true, value: undefined });
    expect((await log.waitFor("turnEnded")).outcome).toEqual({ kind: "aborted" });
    expect(log.ofType("turnStarted")).toHaveLength(1);
    expect(await harness.activity({ sessionId })).toEqual({ ok: true, value: { kind: "idle" } });
  });

  it("re-attaches after a restart and sees the same transcript", async () => {
    const { harness, sessionId, log } = await started();
    harness.script([{ steps: [{ kind: "text", text: "hi" }], usage: null }]);
    await harness.deliver({
      sessionId,
      requestId: request("r1"),
      parts: say("hello"),
      whenBusy: "steer",
    });
    await log.waitFor("turnEnded");
    const before = await harness.transcript({ sessionId });

    const restarted = new FakeHarness({ store: harness.store });
    expect(await restarted.transcript({ sessionId })).toEqual({
      ok: false,
      error: { kind: "unknown_session" },
    });
    expect(
      await restarted.attach({ sessionId, tools: [], guard: writesIn("/repo"), process: "shared" }),
    ).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await restarted.transcript({ sessionId })).toEqual(before);

    const again = await restarted.deliver({
      sessionId,
      requestId: request("r1"),
      parts: say("hello"),
      whenBusy: "steer",
    });
    expect(again).toEqual({ ok: true, value: { kind: "duplicate" } });
  });

  it("turns a capability off with its reason", async () => {
    const { harness } = await started({ off: { fork: "Forking is off in this test." } });
    expect(harness.capabilities.fork).toEqual({
      on: false,
      reason: "Forking is off in this test.",
    });
    expect(harness.capabilities.compact.on).toBe(true);
  });
});
