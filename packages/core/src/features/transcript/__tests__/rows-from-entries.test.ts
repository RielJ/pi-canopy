import { describe, expect, it } from "vitest";
import { EntryKeySchema, RequestIdSchema } from "@/features/harness/port/ids";
import { rowsFromEntries } from "../rows-from-entries";
import { capabilitiesWith } from "./capabilities";
import { fakeSession } from "./fake-session";

const usage = { model: "fake", input: 10, output: 5, cacheRead: null, cacheWrite: null };
const read = {
  kind: "toolCall",
  name: "read",
  toolKind: "read",
  paths: ["src/a.ts"],
  args: { path: "src/a.ts" },
  output: "export {}",
} as const;

describe("rowsFromEntries", () => {
  it("turns a multi-reply turn into rows with usage on its last reply only", async () => {
    const session = await fakeSession();
    session.harness.script([
      {
        steps: [{ kind: "text", text: "Looking." }, read, { kind: "text", text: "Done." }],
        usage,
      },
    ]);
    await session.runTurn("go", "r1");
    const entries = await session.transcript();
    const rows = rowsFromEntries({ entries, capabilities: session.capabilities });
    // The fake writes the whole script into one reply; a steer splits it (next test).
    expect(rows.map((row) => row.kind)).toEqual(["user", "assistant"]);
    expect(rows.map((row) => row.key)).toEqual(
      entries.filter((entry) => entry.kind !== "usage").map((entry) => entry.key),
    );
    const [user, assistant] = rows;
    expect(user).toMatchObject({ kind: "user", seq: 0, forkable: true });
    expect(assistant).toMatchObject({
      kind: "assistant",
      seq: 1,
      end: "done",
      turnEnd: true,
      usage,
      forkable: true,
    });
  });

  it("marks only the last of several replies as the turn end", async () => {
    const session = await fakeSession();
    session.harness.script([
      {
        steps: [{ kind: "text", text: "one" }, { kind: "hold" }, { kind: "text", text: "two" }],
        usage,
      },
    ]);
    const delivered = await session.harness.deliver({
      sessionId: session.sessionId,
      requestId: RequestIdSchema.parse("r1"),
      parts: [{ type: "text", markdown: "go" }],
      whenBusy: "followUp",
    });
    if (!delivered.ok) throw new Error("deliver failed");
    await session.log.waitFor("textDelta");
    await session.harness.deliver({
      sessionId: session.sessionId,
      requestId: RequestIdSchema.parse("r2"),
      parts: [{ type: "text", markdown: "also" }],
      whenBusy: "steer",
    });
    session.harness.release({ sessionId: session.sessionId });
    await session.log.waitFor("turnEnded");
    const rows = rowsFromEntries({
      entries: await session.transcript(),
      capabilities: session.capabilities,
    });
    expect(rows.map((row) => row.kind)).toEqual(["user", "assistant", "user", "assistant"]);
    const assistants = rows.filter((row) => row.kind === "assistant");
    expect(assistants.map((row) => row.turnEnd)).toEqual([true, true]);
    // Usage sits on the reply the usage entry follows, and is set on turn ends only.
    expect(assistants[1]).toMatchObject({ turnEnd: true, usage });
  });

  it("sets usage null, not zero, when the turn reported none", async () => {
    const session = await fakeSession();
    session.harness.script([{ steps: [{ kind: "text", text: "hi" }], usage: null }]);
    await session.runTurn("go", "r1");
    const rows = rowsFromEntries({
      entries: await session.transcript(),
      capabilities: session.capabilities,
    });
    const assistant = rows.find((row) => row.kind === "assistant");
    expect(assistant?.kind === "assistant" && assistant.usage).toBeNull();
  });

  it("leaves usage off a reply another reply follows", () => {
    const key = (id: string) => EntryKeySchema.parse(id);
    const rows = rowsFromEntries({
      entries: [
        { kind: "assistant", key: key("a"), parts: [{ type: "text", markdown: "x" }] },
        { kind: "assistant", key: key("b"), parts: [{ type: "text", markdown: "y" }] },
        { kind: "usage", key: key("u"), usage },
      ],
      capabilities: capabilitiesWith(["fork"]),
    });
    const [first, second] = rows;
    expect(first).toMatchObject({ turnEnd: false });
    expect(first && "usage" in first).toBe(false);
    expect(second).toMatchObject({ turnEnd: true, usage, seq: 1 });
  });

  it("is not forkable when the fork capability is off", async () => {
    const session = await fakeSession({ off: { fork: "The fake has fork off." } });
    session.harness.script([{ steps: [{ kind: "text", text: "hi" }], usage: null }]);
    await session.runTurn("go", "r1");
    const rows = rowsFromEntries({
      entries: await session.transcript(),
      capabilities: session.capabilities,
    });
    expect(
      rows.map((row) => (row.kind === "user" || row.kind === "assistant" ? row.forkable : null)),
    ).toEqual([false, false]);
    expect(rows.length).toBe(2);
  });

  it("keeps the entry's end and error, and shows a notice entry as a notice row", () => {
    const key = (id: string) => EntryKeySchema.parse(id);
    const rows = rowsFromEntries({
      entries: [
        { kind: "notice", key: key("n"), text: "Context compacted." },
        {
          kind: "assistant",
          key: key("a"),
          at: 5,
          parts: [],
          end: "error",
          error: "overloaded",
        },
      ],
      capabilities: capabilitiesWith(),
    });
    expect(rows[0]).toEqual({
      kind: "notice",
      key: "n",
      seq: 0,
      notice: "compaction",
      text: "Context compacted.",
    });
    expect(rows[1]).toMatchObject({ end: "error", error: "overloaded", at: 5, seq: 1 });
  });

  it("keeps an extension message as a custom notice and a !command as a command notice (F56)", () => {
    const key = (id: string) => EntryKeySchema.parse(id);
    const rows = rowsFromEntries({
      entries: [
        { kind: "notice", key: key("m"), notice: "custom", text: "Plan saved" },
        { kind: "notice", key: key("b"), notice: "command", text: "$ ls (exit 0)\na" },
      ],
      capabilities: capabilitiesWith(),
    });
    expect(rows).toEqual([
      { kind: "notice", key: "m", seq: 0, notice: "custom", text: "Plan saved" },
      { kind: "notice", key: "b", seq: 1, notice: "command", text: "$ ls (exit 0)\na" },
    ]);
  });
});
