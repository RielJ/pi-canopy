/** The background run a tool call started, from the results the extensions really return. */
import { describe, expect, it } from "vitest";
import { liveToolOutcome, transcriptFromEntries } from "../pi-transcript";
import { describeToolCall, toolCallView } from "../tool-calls";

const RUN = "2026-12-22T10-00-00-000Z-plan-ab12cd";
const RUN_DIR = `/home/me/.pi/multi-runs/${RUN}`;

type Result = {
  readonly name: string;
  readonly details: Readonly<Record<string, unknown>>;
  readonly isError?: boolean;
};

const TEXT = [{ type: "text", text: "ok" }];

/** The run of the call, read from a saved session. */
function savedRun({ name, details, isError = false }: Result): string | undefined {
  const base = { timestamp: "2026-12-22T10:00:00.000Z" };
  const entries = [
    {
      ...base,
      type: "message",
      id: "a1",
      parentId: null,
      message: {
        role: "assistant",
        content: [{ type: "toolCall", id: "c1", name, arguments: {} }],
        stopReason: "toolUse",
      },
    },
    {
      ...base,
      type: "message",
      id: "r1",
      parentId: "a1",
      message: {
        role: "toolResult",
        toolCallId: "c1",
        toolName: name,
        content: TEXT,
        isError,
        details,
      },
    },
  ];
  const saved = entries.map((entry, ordinal) => ({ ordinal, entry }));
  const calls = transcriptFromEntries({ entries: saved, cwd: "/repo" }).flatMap((entry) =>
    entry.kind === "assistant" ? entry.parts.filter((part) => part.type === "toolCall") : [],
  );
  expect(calls).toHaveLength(1);
  expect(calls[0]?.status).toBe(isError ? "error" : "done");
  return calls[0]?.backgroundRunId;
}

/** The run of the call, as its end event carries it. */
function liveRun({ name, details, isError = false }: Result): string | undefined {
  return toolCallView({
    id: "c1",
    name,
    args: {},
    cwd: "/repo",
    outcome: liveToolOutcome({ result: { content: TEXT, details }, isError }),
    pending: "running",
  }).backgroundRunId;
}

describe("the files of an extension's tool", () => {
  const files = [{ path: "src/a.ts" }, { path: "/repo/src/b.ts" }, { path: "../out.ts" }];

  it.each([
    { name: "read_ranges", args: { files }, kind: "read", paths: ["src/a.ts", "src/b.ts"] },
    { name: "edit_many", args: { files }, kind: "edit", paths: ["src/a.ts", "src/b.ts"] },
    { name: "code_outline", args: { path: "src/a.ts" }, kind: "read", paths: ["src/a.ts"] },
    { name: "ffgrep", args: { pattern: "x", path: "src" }, kind: "search", paths: ["src"] },
    { name: "read_ranges", args: { files: "no" }, kind: "read", paths: [] },
  ])("reads $name as $kind of $paths", ({ name, args, kind, paths }) => {
    expect(describeToolCall({ name, args, cwd: "/repo" })).toMatchObject({ kind, paths });
  });
});

describe("backgroundRunId", () => {
  it.each<Result>([
    { name: "plan_multi", details: { async: true, run: RUN } },
    { name: "review_multi", details: { async: true, run: RUN } },
    { name: "plan_multi", details: { async: false, run: RUN } },
    {
      name: "subagent",
      details: { id: "ab12", name: "Scout", runDir: RUN_DIR, status: "started" },
    },
  ])("is the run $name started: $details", (result) => {
    expect(savedRun(result)).toBe(RUN);
    expect(liveRun(result)).toBe(RUN);
  });

  it.each<Result>([
    // These continue a run another call started.
    { name: "plan_followup", details: { run: RUN, key: "A", ok: true } },
    { name: "review_followup", details: { run: RUN, key: "D", ok: true } },
    { name: "subagent_message", details: { id: "ab12", runDir: RUN_DIR, status: "started" } },
    // In tmux a subagent has no run dir.
    { name: "subagent", details: { id: "ab12", name: "Scout", status: "started" } },
    { name: "subagent", details: { error: "agent required" }, isError: true },
    { name: "plan_multi", details: { run: "" } },
    { name: "bash", details: { run: RUN } },
  ])("is absent for $name: $details", (result) => {
    expect(savedRun(result)).toBeUndefined();
    expect(liveRun(result)).toBeUndefined();
  });
});
