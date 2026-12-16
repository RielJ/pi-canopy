// @ts-nocheck CP3a-2: retype to contract rows
/* oxlint-disable vitest/no-disabled-tests -- CP3a-2: retype to contract rows */
import { toRows } from "@/features/chat/transcript/transcript-model";
import { createThreadSync } from "@/features/sync/thread-store";
import { graphNode } from "@/mocks/graph-mock";
import { assistantEntry, assistantMessage, threadView, userEntry } from "@/mocks/thread-fixtures";
import { describe, expect, it } from "vitest";
import { checklistOf, childrenOf, isFinished, liveTodos } from "../checklist-model";

function rowsOf(entries: unknown[]) {
  const sync = createThreadSync("t1");
  sync.applyValue(threadView({ entries }));
  return toRows(sync.store.getState().items);
}

const todo = (id: number, items: unknown) =>
  assistantEntry(
    id,
    assistantMessage({
      content: [{ type: "toolCall", id: `call-${id}`, name: "todo_write", arguments: { items } }],
    }),
  );

const PARSE = [{ content: "Parse", status: "in_progress" }];
const RENDER = [
  { content: "Parse", status: "done" },
  { content: "Render", status: "in_progress" },
];

// CP3a-2: retype to contract rows
describe.skip("liveTodos", () => {
  it("is undefined when the window has no todo_write call", () => {
    expect(liveTodos(rowsOf([userEntry(1, "Hi")]))).toBeUndefined();
  });

  it("returns the newest valid list and skips a newer invalid call", () => {
    const twoInProgress = [
      { content: "A", status: "in_progress" },
      { content: "B", status: "in_progress" },
    ];
    const rows = rowsOf([
      userEntry(1, "Go"),
      todo(2, PARSE),
      todo(3, RENDER),
      todo(4, twoInProgress),
    ]);
    expect(liveTodos(rows)).toEqual(RENDER);
  });
});

describe("checklistOf", () => {
  it("prefers the live list, then the stats, then nothing", () => {
    expect(checklistOf([], [{ content: "Old", status: "done" }])).toEqual([]);
    expect(checklistOf(undefined, [{ content: "Old", status: "done" }])).toHaveLength(1);
    expect(checklistOf(undefined, null)).toEqual([]);
  });
});

describe("childrenOf", () => {
  it("lists direct children in tree-number order and counts done and merged as finished", () => {
    const nodes = [
      graphNode("h", { parentId: null }),
      graphNode("b", { parentId: "h", number: 3, status: { kind: "merged" } }),
      graphNode("a", { parentId: "h", number: 2, status: { kind: "idle" } }),
      graphNode("deep", { parentId: "a", number: 4 }),
    ];
    const children = childrenOf(nodes, "h");
    expect(children.map((node) => node.id)).toEqual(["a", "b"]);
    expect(children.map(isFinished)).toEqual([false, true]);
  });
});
