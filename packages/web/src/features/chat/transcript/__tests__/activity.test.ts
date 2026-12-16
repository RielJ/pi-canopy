// @ts-nocheck CP3a-2: retype to contract rows
/* oxlint-disable vitest/no-disabled-tests -- CP3a-2: retype to contract rows */
import { createThreadSync } from "@/features/sync/thread-store";
import {
  assistantEntry,
  assistantMessage,
  threadView,
  userEntry,
  type WireAssistantPart,
} from "@/mocks/thread-fixtures";
import { PROPOSE_THREADS_TOOL_NAME } from "@pi-canopy/shared/threads/agent-tools";
import { describe, expect, it } from "vitest";
import {
  activityCounts,
  activityChips,
  activityDuration,
  formatCallCount,
  groupActivity,
  turnEndKeys,
  type ListItem,
} from "../activity";
import { toRows, type ToolCallPart, type TranscriptRow } from "../transcript-model";

function rowsOf(entries: readonly unknown[]): TranscriptRow[] {
  const sync = createThreadSync("t1");
  sync.applyValue(threadView({ entries }));
  return toRows(sync.store.getState().items);
}

function call(id: string, name = "read", args: Record<string, unknown> = { path: `${id}.ts` }) {
  return { type: "toolCall", id, name, arguments: args } as const;
}

/** One reply per part, numbered from `first`, as a model that calls one tool per turn writes. */
function replies(first: number, parts: readonly WireAssistantPart[]) {
  return parts.map((part, offset) =>
    assistantEntry(first + offset, assistantMessage({ content: [part] })),
  );
}

function shape(items: readonly ListItem[]): string[] {
  return items.map((item) =>
    item.kind === "row" ? item.key : `[${item.rows.map((row) => row.key).join(",")}]`,
  );
}

function calls(...names: string[]): ToolCallPart[] {
  return names.map((name, index): ToolCallPart => {
    const args: Record<string, string> =
      name === "bash" ? { command: `cmd ${index}` } : { path: `p${index}` };
    return { type: "toolCall", id: `c${index}`, name, arguments: args };
  });
}

// CP3a-2: retype to contract rows
describe.skip("groupActivity", () => {
  it("keeps a lone read as its own row", () => {
    const rows = rowsOf([userEntry(1, "go"), ...replies(2, [call("a")])]);
    expect(shape(groupActivity(rows).items)).toEqual(["1", "2"]);
  });

  it("never folds edits, writes or commands, and they break a run of reads", () => {
    const rows = rowsOf([
      ...replies(1, [call("a"), call("b")]),
      ...replies(3, [
        call("e", "edit"),
        call("w", "write"),
        call("r", "bash", { command: "pnpm test" }),
      ]),
      ...replies(6, [call("c"), call("d", "grep", { pattern: "x" })]),
    ]);
    expect(shape(groupActivity(rows).items)).toEqual(["[1,2]", "3", "4", "5", "[6,7]"]);
  });

  it("folds shell commands that only read in with the reads", () => {
    const rows = rowsOf([
      ...replies(1, [
        call("a"),
        call("b", "bash", { command: "cd packages/web && sed -n 1,40p a.ts; wc -l b.ts" }),
        call("c", "run", { argv: ["git", "log", "--oneline", "-5"] }),
        call("d", "bash", { command: "cd x && python3 - <<'EOF'\nprint(1)\nEOF" }),
      ]),
    ]);
    expect(shape(groupActivity(rows).items)).toEqual(["[1,2,3]", "4"]);
  });

  it("keeps a reply that mixes a read with an edit out of a group", () => {
    const rows = rowsOf([
      ...replies(1, [call("a"), call("b")]),
      assistantEntry(3, assistantMessage({ content: [call("c"), call("e", "edit")] })),
    ]);
    expect(shape(groupActivity(rows).items)).toEqual(["[1,2]", "3"]);
  });

  it("collapses reads in a row into one activity item keyed by the first row", () => {
    const rows = rowsOf([
      userEntry(1, "go"),
      ...replies(2, [call("a"), call("b"), call("c"), call("d")]),
    ]);
    const { items, itemOfRow } = groupActivity(rows);
    expect(shape(items)).toEqual(["1", "[2,3,4,5]"]);
    expect(items[1]).toMatchObject({ kind: "activity", key: "2", rowIndex: 1 });
    expect(itemOfRow).toEqual([0, 1, 1, 1, 1]);
  });

  it("counts calls, not replies: one reply with four calls is an activity item", () => {
    const rows = rowsOf([
      assistantEntry(
        1,
        assistantMessage({ content: [call("a"), call("b"), call("c"), call("d")] }),
      ),
    ]);
    expect(shape(groupActivity(rows).items)).toEqual(["[1]"]);
  });

  it("breaks a run at assistant text, and thinking does not", () => {
    const rows = rowsOf([
      ...replies(1, [call("a"), call("b")]),
      assistantEntry(3, assistantMessage({ content: [{ type: "text", text: "Found it." }] })),
      ...replies(4, [call("c"), call("d")]),
      assistantEntry(
        6,
        assistantMessage({ content: [{ type: "thinking", thinking: "hmm" }, call("e")] }),
      ),
      ...replies(7, [call("f")]),
    ]);
    expect(shape(groupActivity(rows).items)).toEqual(["[1,2]", "3", "[4,5,6,7]"]);
  });

  it("never folds an ask_user question into a group", () => {
    const rows = rowsOf([
      ...replies(1, [call("a"), call("b"), call("c")]),
      ...replies(4, [call("q", "ask_user", { question: "Which host?" })]),
    ]);
    expect(shape(groupActivity(rows).items)).toEqual(["[1,2,3]", "4"]);
  });

  it("never folds a message between nodes into a group (C5b)", () => {
    const rows = rowsOf([
      ...replies(1, [call("a"), call("b"), call("c")]),
      ...replies(4, [call("m", "send", { to: "parent", text: "FYI" })]),
      ...replies(5, [call("q", "ask", { to: "Docs", kind: "code", question: "Where?" })]),
    ]);
    expect(shape(groupActivity(rows).items)).toEqual(["[1,2,3]", "4", "5"]);
  });

  it("breaks a run at a row with a fork card or a plan call", () => {
    const entries = [
      ...replies(1, [call("a"), call("b"), call("c")]),
      ...replies(4, [call("p", PROPOSE_THREADS_TOOL_NAME, { title: "plan" })]),
      ...replies(5, [call("d"), call("e"), call("f"), call("g")]),
    ];
    const rows = rowsOf(entries);
    expect(shape(groupActivity(rows).items)).toEqual(["[1,2,3]", "4", "[5,6,7,8]"]);
    expect(shape(groupActivity(rows, (key) => key === "6").items)).toEqual([
      "[1,2,3]",
      "4",
      "5",
      "6",
      "[7,8]",
    ]);
  });

  it("keeps a failed request's row out of a group, so its error line stays visible", () => {
    const rows = rowsOf([
      ...replies(1, [call("a"), call("b"), call("c")]),
      assistantEntry(4, assistantMessage({ content: [call("d")], stopReason: "error" })),
    ]);
    expect(shape(groupActivity(rows).items)).toEqual(["[1,2,3]", "4"]);
  });

  it("keeps the group's key when a fifth call joins it", () => {
    const four = rowsOf(replies(1, [call("a"), call("b"), call("c"), call("d")]));
    const five = rowsOf(replies(1, [call("a"), call("b"), call("c"), call("d"), call("e")]));
    expect(groupActivity(four).items[0]?.key).toBe("1");
    expect(groupActivity(five).items[0]).toMatchObject({ key: "1", calls: { length: 5 } });
  });

  it("puts the run's tool call count on its last activity item while the run is active", () => {
    const rows: TranscriptRow[] = [
      ...rowsOf([
        userEntry(1, "go"),
        ...replies(2, [call("a"), call("b"), call("c"), call("d")]),
        assistantEntry(6, assistantMessage({ content: [{ type: "text", text: "Next." }] })),
        ...replies(7, [call("e"), call("f"), call("g"), call("h"), call("i")]),
      ]),
      { kind: "live", key: "live" },
    ];
    const items = groupActivity(rows).items;
    expect(items.map((item) => (item.kind === "activity" ? item.runningCount : null))).toEqual([
      null,
      undefined,
      null,
      9,
      null,
    ]);
    // A finished run shows no count.
    const done = groupActivity(rows.slice(0, -1)).items;
    expect(done.some((item) => item.kind === "activity" && item.runningCount !== undefined)).toBe(
      false,
    );
  });
});

describe("activity summary", () => {
  // CP3a-2: retype to contract rows
  it.skip("says what was explored: files, then searches, then folders, then commands", () => {
    expect(activityCounts(calls("grep", "read", "read", "ls", "bash"))).toBe(
      "Explored 2 files, 1 search, 1 folder, 1 command",
    );
    expect(activityCounts(calls("find", "glob", "grep"))).toBe("Explored 3 searches");
    expect(activityCounts(calls("read"))).toBe("Explored 1 file");
  });

  // CP3a-2: retype to contract rows
  it.skip("names distinct targets as chips: file names, commands without their cd, +N past four", () => {
    const explored: ToolCallPart[] = [
      { type: "toolCall", id: "a", name: "read", arguments: { path: "src/chat/chat-list.tsx" } },
      { type: "toolCall", id: "b", name: "read", arguments: { path: "src/chat/chat-list.tsx" } },
      {
        type: "toolCall",
        id: "c",
        name: "bash",
        arguments: { command: "cd src && rg -n ChatList" },
      },
      { type: "toolCall", id: "d", name: "grep", arguments: { pattern: "archived" } },
    ];
    expect(activityChips(explored)).toEqual({
      chips: ["chat-list.tsx", "rg -n ChatList", "archived"],
      rest: 0,
    });
    expect(activityChips(calls("read", "read", "read", "read", "read", "read"))).toEqual({
      chips: ["p0", "p1", "p2", "p3"],
      rest: 2,
    });
  });

  // CP3a-2: retype to contract rows
  it.skip("cuts a long chip with an ellipsis", () => {
    const [chip] = activityChips(
      calls("bash").map((c) => ({
        ...c,
        arguments: { command: `grep -n ${"x".repeat(60)} a.ts` },
      })),
    ).chips;
    expect(chip).toHaveLength(40);
    expect(chip?.endsWith("…")).toBe(true);
  });

  // CP3a-2: retype to contract rows
  it.skip("sums the run's response times, skipping replies without one", () => {
    const timed = (ms: number | undefined) => {
      // The wire message as pi-ai records it; the fixture's type has no `durationMs`.
      const message = { ...assistantMessage({ content: [call("a")] }), durationMs: ms };
      return assistantEntry(2, message);
    };
    const rows = rowsOf([timed(4_000), timed(undefined), timed(9_000)]).filter(
      (row) => row.kind === "assistant",
    );
    expect(activityDuration(rows)).toBe(13_000);
    expect(activityDuration(rows.slice(1, 2))).toBeUndefined();
  });

  it("counts tool calls with a plural", () => {
    expect(formatCallCount(1)).toBe("1 tool call");
    expect(formatCallCount(9)).toBe("9 tool calls");
  });
});

// CP3a-2: retype to contract rows
describe.skip("turnEndKeys", () => {
  it("marks each turn's last reply only", () => {
    const rows = rowsOf([
      userEntry(1, "go"),
      ...replies(2, [call("a"), { type: "text", text: "Done." }]),
      userEntry(4, "again"),
      assistantEntry(5, assistantMessage({ content: [{ type: "text", text: "Sure." }] })),
    ]);
    expect([...turnEndKeys(rows)]).toEqual(["5", "3"]);
  });

  it("flags tool-only replies as compact and text replies as spaced", () => {
    const rows = rowsOf([
      userEntry(1, "go"),
      ...replies(2, [call("a"), { type: "text", text: "Done." }]),
    ]);
    const { items } = groupActivity(rows);
    expect(items.slice(1)).toMatchObject([
      { key: "2", compact: true, turnEnd: false },
      { key: "3", compact: false, turnEnd: true },
    ]);
  });
});
