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
  activityTargets,
  formatCallCount,
  groupActivity,
  groupOutline,
  type ListItem,
} from "./activity";
import { outlineOf, toRows, type ToolCallPart, type TranscriptRow } from "./transcript-model";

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

describe("groupOutline", () => {
  it("lists an activity group as one reply line with its counts, at its first row", () => {
    const rows = rowsOf([
      userEntry(1, "go"),
      ...replies(2, [
        call("a", "find", { pattern: "*.ts" }),
        call("b", "find", { pattern: "*.tsx" }),
        call("c", "grep", { pattern: "route" }),
        call("d", "bash", { command: "ls" }),
        call("e"),
        call("f"),
      ]),
      assistantEntry(8, assistantMessage({ content: [{ type: "text", text: "Done." }] })),
    ]);
    const outline = groupOutline(outlineOf(rows), groupActivity(rows).items);
    expect(outline.map(({ key, row, label }) => ({ key, row, label }))).toEqual([
      { key: "1", row: 0, label: "go" },
      { key: "2", row: 1, label: "2 globs, 1 grep, 1 command, 2 reads" },
      { key: "8", row: 7, label: "Done." },
    ]);
  });

  it("keeps ungrouped tool calls as their own lines", () => {
    const rows = rowsOf([userEntry(1, "go"), ...replies(2, [call("a"), call("b")])]);
    const labels = groupOutline(outlineOf(rows), groupActivity(rows).items).map(
      (entry) => entry.label,
    );
    expect(labels).toEqual(["go", "Ran read", "Ran read"]);
  });
});

describe("groupActivity", () => {
  it("keeps three tool calls as individual rows", () => {
    const rows = rowsOf([userEntry(1, "go"), ...replies(2, [call("a"), call("b"), call("c")])]);
    expect(shape(groupActivity(rows).items)).toEqual(["1", "2", "3", "4"]);
  });

  it("collapses four tool calls in a row into one activity item keyed by the first row", () => {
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
    expect(shape(groupActivity(rows).items)).toEqual(["1", "2", "3", "[4,5,6,7]"]);
  });

  it("never folds an ask_user question into a group", () => {
    const rows = rowsOf([
      ...replies(1, [call("a"), call("b"), call("c")]),
      ...replies(4, [call("q", "ask_user", { question: "Which host?" })]),
    ]);
    expect(shape(groupActivity(rows).items)).toEqual(["1", "2", "3", "4"]);
  });

  it("breaks a run at a row with a fork card or a plan call", () => {
    const entries = [
      ...replies(1, [call("a"), call("b"), call("c")]),
      ...replies(4, [call("p", PROPOSE_THREADS_TOOL_NAME, { title: "plan" })]),
      ...replies(5, [call("d"), call("e"), call("f"), call("g")]),
    ];
    const rows = rowsOf(entries);
    expect(shape(groupActivity(rows).items)).toEqual(["1", "2", "3", "4", "[5,6,7,8]"]);
    expect(shape(groupActivity(rows, (key) => key === "6").items)).toEqual([
      "1",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
    ]);
  });

  it("keeps a failed request's row out of a group, so its error line stays visible", () => {
    const rows = rowsOf([
      ...replies(1, [call("a"), call("b"), call("c")]),
      assistantEntry(4, assistantMessage({ content: [call("d")], stopReason: "error" })),
    ]);
    expect(shape(groupActivity(rows).items)).toEqual(["1", "2", "3", "4"]);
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
  it("counts calls by kind in order of first use, with plurals", () => {
    expect(activityCounts(calls("find", "glob", "grep", "bash"))).toBe(
      "2 globs, 1 grep, 1 command",
    );
    expect(activityCounts(calls("bash", "run", "read", "screenshot"))).toBe(
      "2 commands, 1 read, 1 screenshot call",
    );
  });

  it("shows the first two targets and +N for the rest", () => {
    expect(activityTargets(calls("read", "bash", "read", "read"))).toBe("p0, cmd 1 +2");
    expect(activityTargets(calls("read", "read"))).toBe("p0, p1");
  });

  it("counts tool calls with a plural", () => {
    expect(formatCallCount(1)).toBe("1 tool call");
    expect(formatCallCount(9)).toBe("9 tool calls");
  });
});
