import {
  assistantRow,
  liveRow,
  noticeRow,
  pulledRow,
  textPart,
  thinkingPart,
  toolCall,
  userRow,
} from "@/mocks/row-builder";
import type { JsonObject } from "@pi-canopy/shared/json";
import type { AssistantPart, ToolCallView } from "@pi-canopy/shared/transcript/transcript-parts";
import { PROPOSE_THREADS_TOOL_NAME } from "@pi-canopy/shared/canopy-tools/threads-tools";
import { describe, expect, it } from "vitest";
import {
  activityCounts,
  activityChips,
  activityDuration,
  formatCallCount,
  groupActivity,
  turnEndKeys,
  type AssistantRowItem,
  type ListItem,
} from "../activity";
import type { TranscriptRow } from "../../transcript-model";

function call(id: string, name = "read", args: JsonObject = { path: `${id}.ts` }): ToolCallView {
  return toolCall({ id, name, args });
}

/** One reply per part, numbered from `first`, as a model that calls one tool per turn writes. */
function replies(first: number, parts: readonly AssistantPart[]): AssistantRowItem[] {
  return parts.map((part, offset) => assistantRow({ seq: first + offset, parts: [part] }));
}

function shape(items: readonly ListItem[]): string[] {
  return items.map((item) =>
    item.kind === "row" ? item.key : `[${item.rows.map((row) => row.key).join(",")}]`,
  );
}

function calls(...names: string[]): ToolCallView[] {
  return names.map((name, index) =>
    call(`c${index}`, name, name === "bash" ? { command: `cmd ${index}` } : { path: `p${index}` }),
  );
}

describe("a message from canopy or another node", () => {
  const reply = (seq: number) => assistantRow({ seq, parts: [textPart("Done.")] });

  it("ends the turn before it, unlike a notice in the middle of a turn", () => {
    const report = pulledRow({
      seq: 2,
      via: "roll_up",
      fromThreadId: "t-1",
      title: "Child",
      summary: "Done.",
    });
    const note = noticeRow({ seq: 4, notice: "custom", text: "Note", startsTurn: true });
    const compacted = noticeRow({ seq: 6, notice: "compaction" });
    const rows = [reply(1), report, reply(3), note, reply(5), compacted, reply(7)];
    expect([...turnEndKeys(rows)].toSorted()).toEqual(["a1", "a3", "a7"]);
  });
});

describe("groupActivity", () => {
  it("keeps a lone read as its own row", () => {
    const rows = [userRow({ seq: 1, text: "go" }), ...replies(2, [call("a")])];
    expect(shape(groupActivity(rows).items)).toEqual(["u1", "a2"]);
  });

  it("never folds edits, writes or commands, and they break a run of reads", () => {
    const rows = [
      ...replies(1, [call("a"), call("b")]),
      ...replies(3, [
        call("e", "edit"),
        call("w", "write"),
        call("r", "bash", { command: "pnpm test" }),
      ]),
      ...replies(6, [call("c"), call("d", "grep", { pattern: "x" })]),
    ];
    expect(shape(groupActivity(rows).items)).toEqual(["[a1,a2]", "a3", "a4", "a5", "[a6,a7]"]);
  });

  it("folds shell commands that only read in with the reads", () => {
    const rows = replies(1, [
      call("a"),
      call("b", "bash", { command: "cd packages/web && sed -n 1,40p a.ts; wc -l b.ts" }),
      call("c", "run", { argv: ["git", "log", "--oneline", "-5"] }),
      call("d", "bash", { command: "cd x && python3 - <<'EOF'\nprint(1)\nEOF" }),
    ]);
    expect(shape(groupActivity(rows).items)).toEqual(["[a1,a2,a3]", "a4"]);
  });

  it("keeps a reply that mixes a read with an edit out of a group", () => {
    const rows = [
      ...replies(1, [call("a"), call("b")]),
      assistantRow({ seq: 3, parts: [call("c"), call("e", "edit")] }),
    ];
    expect(shape(groupActivity(rows).items)).toEqual(["[a1,a2]", "a3"]);
  });

  it("collapses reads in a row into one activity item keyed by the first row", () => {
    const rows = [
      userRow({ seq: 1, text: "go" }),
      ...replies(2, [call("a"), call("b"), call("c"), call("d")]),
    ];
    const { items, itemOfRow } = groupActivity(rows);
    expect(shape(items)).toEqual(["u1", "[a2,a3,a4,a5]"]);
    expect(items[1]).toMatchObject({ kind: "activity", key: "a2", rowIndex: 1 });
    expect(itemOfRow).toEqual([0, 1, 1, 1, 1]);
  });

  it("counts calls, not replies: one reply with four calls is an activity item", () => {
    const rows = [assistantRow({ seq: 1, parts: [call("a"), call("b"), call("c"), call("d")] })];
    expect(shape(groupActivity(rows).items)).toEqual(["[a1]"]);
  });

  it("breaks a run at assistant text, and thinking does not", () => {
    const rows = [
      ...replies(1, [call("a"), call("b")]),
      assistantRow({ seq: 3, parts: [textPart("Found it.")] }),
      ...replies(4, [call("c"), call("d")]),
      assistantRow({ seq: 6, parts: [thinkingPart("hmm"), call("e")] }),
      ...replies(7, [call("f")]),
    ];
    expect(shape(groupActivity(rows).items)).toEqual(["[a1,a2]", "a3", "[a4,a5,a6,a7]"]);
  });

  it("never folds an ask_user question into a group", () => {
    const rows = [
      ...replies(1, [call("a"), call("b"), call("c")]),
      ...replies(4, [call("q", "ask_user", { question: "Which host?" })]),
    ];
    expect(shape(groupActivity(rows).items)).toEqual(["[a1,a2,a3]", "a4"]);
  });

  it("never folds a message between nodes into a group (C5b)", () => {
    const rows = [
      ...replies(1, [call("a"), call("b"), call("c")]),
      ...replies(4, [call("m", "send", { to: "parent", text: "FYI" })]),
      ...replies(5, [call("q", "ask", { to: "Docs", kind: "code", question: "Where?" })]),
    ];
    expect(shape(groupActivity(rows).items)).toEqual(["[a1,a2,a3]", "a4", "a5"]);
  });

  it("breaks a run at a row with a fork card or a plan call", () => {
    const rows = [
      ...replies(1, [call("a"), call("b"), call("c")]),
      ...replies(4, [call("p", PROPOSE_THREADS_TOOL_NAME, { title: "plan" })]),
      ...replies(5, [call("d"), call("e"), call("f"), call("g")]),
    ];
    expect(shape(groupActivity(rows).items)).toEqual(["[a1,a2,a3]", "a4", "[a5,a6,a7,a8]"]);
    expect(shape(groupActivity(rows, (key) => key === "a6").items)).toEqual([
      "[a1,a2,a3]",
      "a4",
      "a5",
      "a6",
      "[a7,a8]",
    ]);
  });

  it("keeps a failed request's row out of a group, so its error line stays visible", () => {
    const rows = [
      ...replies(1, [call("a"), call("b"), call("c")]),
      assistantRow({ seq: 4, parts: [call("d")], end: "error", error: "boom" }),
    ];
    expect(shape(groupActivity(rows).items)).toEqual(["[a1,a2,a3]", "a4"]);
  });

  it("keeps the group's key when a fifth call joins it", () => {
    const four = replies(1, [call("a"), call("b"), call("c"), call("d")]);
    const five = replies(1, [call("a"), call("b"), call("c"), call("d"), call("e")]);
    expect(groupActivity(four).items[0]?.key).toBe("a1");
    expect(groupActivity(five).items[0]).toMatchObject({ key: "a1", calls: { length: 5 } });
  });

  it("puts the run's tool call count on its last activity item while the run is active", () => {
    const rows: TranscriptRow[] = [
      userRow({ seq: 1, text: "go" }),
      ...replies(2, [call("a"), call("b"), call("c"), call("d")]),
      assistantRow({ seq: 6, parts: [textPart("Next.")] }),
      ...replies(7, [call("e"), call("f"), call("g"), call("h"), call("i")]),
      liveRow({ seq: 12, parts: [] }),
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
  it("says what was explored: files, then searches, then commands", () => {
    // `ls` and `find` are searches on the contract (the adapter's `kind`).
    expect(activityCounts(calls("grep", "read", "read", "ls", "bash"))).toBe(
      "Explored 2 files, 2 searches, 1 command",
    );
    expect(activityCounts(calls("find", "ls", "grep"))).toBe("Explored 3 searches");
    expect(activityCounts(calls("read"))).toBe("Explored 1 file");
  });

  it("counts and names every file of a call that reads several", () => {
    const several = { ...call("a", "read", {}), paths: ["src/a.ts", "src/b.ts", "src/c.ts"] };
    expect(activityCounts([several])).toBe("Explored 3 files");
    expect(activityChips([several]).chips).toEqual(["a.ts and 2 more"]);
  });

  it("names distinct targets as chips: file names, commands without their cd, +N past four", () => {
    const explored = [
      call("a", "read", { path: "src/chat/chat-list.tsx" }),
      call("b", "read", { path: "src/chat/chat-list.tsx" }),
      call("c", "bash", { command: "cd src && rg -n ChatList" }),
      call("d", "grep", { pattern: "archived" }),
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

  it("cuts a long chip with an ellipsis", () => {
    const [chip] = activityChips([
      call("a", "bash", { command: `grep -n ${"x".repeat(60)} a.ts` }),
    ]).chips;
    expect(chip).toHaveLength(40);
    expect(chip?.endsWith("…")).toBe(true);
  });

  it("sums the run's response times, skipping replies without one", () => {
    const timed = (seq: number, durationMs?: number): AssistantRowItem => ({
      ...assistantRow({ seq, parts: [call("a")] }),
      ...(durationMs === undefined ? {} : { durationMs }),
    });
    const rows = [timed(1, 4_000), timed(2), timed(3, 9_000)];
    expect(activityDuration(rows)).toBe(13_000);
    expect(activityDuration(rows.slice(1, 2))).toBeUndefined();
  });

  it("counts tool calls with a plural", () => {
    expect(formatCallCount(1)).toBe("1 tool call");
    expect(formatCallCount(9)).toBe("9 tool calls");
  });
});

describe("turnEndKeys", () => {
  it("marks each turn's last reply only", () => {
    const rows = [
      userRow({ seq: 1, text: "go" }),
      ...replies(2, [call("a"), textPart("Done.")]),
      userRow({ seq: 4, text: "again" }),
      assistantRow({ seq: 5, parts: [textPart("Sure.")] }),
    ];
    expect([...turnEndKeys(rows)]).toEqual(["a5", "a3"]);
  });

  it("flags tool-only replies as compact and text replies as spaced", () => {
    const rows = [userRow({ seq: 1, text: "go" }), ...replies(2, [call("a"), textPart("Done.")])];
    const { items } = groupActivity(rows);
    expect(items.slice(1)).toMatchObject([
      { key: "a2", compact: true, turnEnd: false },
      { key: "a3", compact: false, turnEnd: true },
    ]);
  });
});
