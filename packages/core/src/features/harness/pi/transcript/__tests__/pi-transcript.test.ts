import type { OrdinalEntry } from "@pi-canopy/host/protocol/session-entries";
import { describe, expect, it } from "vitest";
import { liveToolOutcome, transcriptFromEntries } from "../pi-transcript";

let ordinal = 0;
let previous: string | null = null;

function entry(
  id: string,
  type: string,
  rest: object,
  at = "2026-12-16T00:00:00.000Z",
): OrdinalEntry {
  ordinal += 1;
  const parentId = previous;
  previous = id;
  return { ordinal, entry: { type, id, parentId, timestamp: at, ...rest } };
}

function reset(): void {
  ordinal = 0;
  previous = null;
}

const usage = (input: number, output: number) => ({
  input,
  output,
  cacheRead: 10,
  cacheWrite: 0,
  totalTokens: input + output,
});

function user(id: string, text: string, timestamp: number): OrdinalEntry {
  return entry(id, "message", {
    message: { role: "user", content: [{ type: "text", text }], timestamp },
  });
}

function assistant(id: string, content: object[], rest: object = {}): OrdinalEntry {
  return entry(id, "message", {
    message: {
      role: "assistant",
      content,
      model: "s1",
      usage: usage(100, 20),
      stopReason: "stop",
      timestamp: 2_000,
      ...rest,
    },
  });
}

function toolResult(id: string, callId: string, text: string, rest: object = {}): OrdinalEntry {
  return entry(id, "message", {
    message: {
      role: "toolResult",
      toolCallId: callId,
      toolName: "x",
      content: [{ type: "text", text }],
      isError: false,
      timestamp: 3_000,
      ...rest,
    },
  });
}

describe("transcriptFromEntries", () => {
  it("joins tool results into their calls, keeps part indexes and puts one usage entry after the turn", () => {
    reset();
    const entries = [
      user("u1", "fix it", 1_000),
      assistant(
        "a1",
        [
          { type: "thinking", thinking: "hmm", redacted: false },
          { type: "text", text: "Looking." },
          { type: "toolCall", id: "c1", name: "read", arguments: { path: "/repo/src/app.ts" } },
          { type: "toolCall", id: "c2", name: "bash", arguments: { command: "pnpm test" } },
        ],
        { stopReason: "toolUse" },
      ),
      toolResult("r1", "c1", "export {}"),
      toolResult("r2", "c2", "boom\n\nCommand exited with code 2", { isError: true }),
      assistant("a2", [{ type: "text", text: "Done." }]),
    ];

    const out = transcriptFromEntries({ entries, cwd: "/repo" });

    expect(out.map((e) => e.kind)).toEqual(["user", "assistant", "assistant", "usage"]);
    expect(out[0]).toMatchObject({ kind: "user", key: "u1", at: 1_000 });
    const first = out[1];
    if (first?.kind !== "assistant") throw new Error("expected assistant");
    expect(first.at).toBe(2_000);
    expect(first.end).toBeUndefined();
    // Its own request's usage; the entry after the turn has the sum.
    expect(first.usage).toMatchObject({ input: 100, output: 20, cacheRead: 10 });
    expect(first.parts.map((p) => p.type)).toEqual(["thinking", "text", "toolCall", "toolCall"]);
    expect(first.parts[2]).toMatchObject({
      type: "toolCall",
      id: "c1",
      kind: "read",
      paths: ["src/app.ts"],
      argsSummary: "src/app.ts",
      status: "done",
      result: { text: "export {}", images: [] },
    });
    expect(first.parts[3]).toMatchObject({
      kind: "shell",
      argsSummary: "pnpm test",
      status: "error",
      exitCode: 2,
    });
    expect(out[3]).toEqual({
      kind: "usage",
      key: "a2:usage",
      usage: { model: "s1", input: 200, output: 40, cacheRead: 20, cacheWrite: 0 },
    });
  });

  it("splits usage at a steer and leaves out usage pi did not report", () => {
    reset();
    const entries = [
      user("u1", "go", 1_000),
      assistant("a1", [{ type: "text", text: "one" }]),
      user("u2", "steer", 2_500),
      entry("a2", "message", {
        message: { role: "assistant", content: [{ type: "text", text: "two" }], model: "s1" },
      }),
    ];
    const out = transcriptFromEntries({ entries, cwd: "/repo" });
    expect(out.map((e) => e.kind)).toEqual(["user", "assistant", "usage", "user", "assistant"]);
  });

  it("times each reply from the message that started its turn (F50)", () => {
    reset();
    const at = (second: number) => new Date(second * 1_000).toISOString();
    const say = (id: string, second: number, message: object) =>
      entry(id, "message", { message }, at(second));
    const reply = (stopReason: string) => ({ role: "assistant", content: [], stopReason });
    const entries = [
      // Queued long before the turn that took it: the time it was saved counts.
      say("u1", 10, { role: "user", content: "go", timestamp: 1_000 }),
      say("a1", 12, reply("toolUse")),
      entry("m1", "custom_message", { customType: "x", content: "in the turn" }, at(13)),
      say("a2", 15, reply("stop")),
      entry("m2", "custom_message", { customType: "x", content: "starts a turn" }, at(60)),
      say("a3", 61, reply("stop")),
    ];
    const elapsed = transcriptFromEntries({ entries, cwd: "/repo" }).flatMap((e) =>
      e.kind === "assistant" ? [e.elapsedMs] : [],
    );
    expect(elapsed).toEqual([2_000, 5_000, 1_000]);
  });

  it("maps stop reasons to end and error", () => {
    reset();
    const entries = [
      assistant("a1", [], { stopReason: "aborted" }),
      user("u1", "again", 4_000),
      assistant("a2", [], { stopReason: "error", errorMessage: "429 slow down" }),
      user("u2", "more", 5_000),
      assistant("a3", [{ type: "text", text: "cut" }], { stopReason: "length" }),
    ];
    const ends = transcriptFromEntries({ entries, cwd: "/repo" }).flatMap((e) =>
      e.kind === "assistant" ? [[e.end, e.error]] : [],
    );
    expect(ends).toEqual([
      ["stopped", undefined],
      ["error", "429 slow down"],
      ["outputLimit", undefined],
    ]);
  });

  it("marks a call with no result unanswered, and reads an edit's patch", () => {
    reset();
    const patch = "--- a\n+++ b\n@@ -1 +1,2 @@\n-old\n+new\n+more\n";
    const entries = [
      assistant("a1", [
        { type: "toolCall", id: "c1", name: "edit", arguments: { path: "x.ts" } },
        { type: "toolCall", id: "c2", name: "write", arguments: { path: "../outside.ts" } },
      ]),
      toolResult("r1", "c1", "ok", { details: { diff: "d", patch } }),
    ];
    const out = transcriptFromEntries({ entries, cwd: "/repo" });
    const parts = out[0]?.kind === "assistant" ? out[0].parts : [];
    expect(parts[0]).toMatchObject({ kind: "edit", diffStat: { added: 2, removed: 1 }, patch });
    expect(parts[1]).toMatchObject({ kind: "write", status: "unanswered", paths: [] });
  });

  it("turns compaction, shown extension messages and !commands into notices; follows the active branch", () => {
    reset();
    const entries = [
      user("u1", "hi", 1_000),
      entry("k1", "compaction", { summary: "s", firstKeptEntryId: "u1", tokensBefore: 12_345 }),
      entry("m1", "custom_message", { customType: "x", content: "Plan saved", display: true }),
      entry("m2", "custom_message", { customType: "x", content: "hidden", display: false }),
      entry("b1", "message", {
        message: { role: "bashExecution", command: "ls", output: "a\nb\n", exitCode: 0 },
      }),
      entry("l1", "model_change", { provider: "p", modelId: "m" }),
    ];
    const out = transcriptFromEntries({ entries, cwd: "/repo" });
    expect(out.map((e) => (e.kind === "notice" ? e.text : e.kind))).toEqual([
      "user",
      "The conversation so far (12,345 tokens) was compacted into a summary.",
      "Plan saved",
      "$ ls (exit 0)\na\nb",
    ]);
    expect(out.flatMap((e) => (e.kind === "notice" ? [e.notice] : []))).toEqual([
      "compaction",
      "custom",
      "command",
    ]);

    // An abandoned branch is left out: u3's parent is u1, so u2 is not on the path.
    reset();
    const root = user("u1", "root", 1);
    const abandoned = user("u2", "abandoned", 2);
    ordinal += 1;
    const live: OrdinalEntry = {
      ordinal,
      entry: {
        type: "message",
        id: "u3",
        parentId: "u1",
        timestamp: "2026-12-16T00:00:00.000Z",
        message: { role: "user", content: "live", timestamp: 3 },
      },
    };
    const branch = transcriptFromEntries({ entries: [root, abandoned, live], cwd: "/repo" });
    expect(branch.map((e) => e.key)).toEqual(["u1", "u3"]);
  });
});

it("keeps the text of a live result without details, as pi's `read` sends it", () => {
  const result = { content: [{ type: "text", text: "contents" }], structuredContent: "contents" };
  expect(liveToolOutcome({ result, isError: false }).text).toBe("contents");
});
