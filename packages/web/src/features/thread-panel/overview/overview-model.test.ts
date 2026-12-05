import type { TaskRow } from "@pi-canopy/shared/tasks/task";
import { describe, expect, it } from "vitest";
import { cacheHitPercent, contextBar, linkedSeeds, totalCalls } from "./overview-model";

const model = { provider: "anthropic", model: "opus" };

describe("contextBar", () => {
  it("shows the prompt over the window, and warns past the compaction point", () => {
    expect(contextBar({ ...model, tokens: 124_000, window: 200_000, compactAt: 147_232 })).toEqual({
      percent: 62,
      label: "124k of 200k",
      compactionSoon: false,
    });
    expect(
      contextBar({ ...model, tokens: 150_000, window: 200_000, compactAt: 147_232 }),
    ).toMatchObject({ percent: 75, compactionSoon: true });
  });

  it("has no percentage without a window and never warns without a compaction point", () => {
    expect(contextBar({ ...model, tokens: 9_600, window: null, compactAt: null })).toEqual({
      percent: null,
      label: "9.6k",
      compactionSoon: false,
    });
  });
});

describe("cacheHitPercent", () => {
  it("is cache read over all input sent", () => {
    const usage = { requests: 2, input: 100, output: 5, cacheRead: 700, cacheWrite: 200, cost: 0 };
    expect(cacheHitPercent(usage)).toBe(70);
    expect(cacheHitPercent({ ...usage, input: 0, cacheRead: 0, cacheWrite: 0 })).toBeNull();
  });
});

describe("totalCalls", () => {
  it("sums every tool's calls", () => {
    expect(
      totalCalls([
        { name: "rg", count: 18 },
        { name: "read", count: 12 },
      ]),
    ).toBe(30);
  });
});

function task(fields: Partial<TaskRow> & Pick<TaskRow, "id">): TaskRow {
  return {
    projectId: "p",
    slug: fields.id,
    title: fields.id,
    body: "",
    kind: "feature",
    tags: [],
    blockedBy: [],
    takenBy: null,
    threads: [],
    closed: null,
    filedBy: { kind: "user" },
    createdAt: 0,
    updatedAt: 0,
    state: "ready",
    unblocks: 0,
    ...fields,
  };
}

describe("linkedSeeds", () => {
  it("lists the seed it works on, then ones it took before, then ones it filed, once each", () => {
    const tasks = [
      task({ id: "filed", filedBy: { kind: "thread", threadId: "7" } }),
      task({ id: "older", threads: ["7"], updatedAt: 1 }),
      task({ id: "newer", threads: ["3", "7"], takenBy: "3", updatedAt: 2 }),
      task({ id: "unrelated", threads: ["3"], takenBy: "3" }),
      task({
        id: "working",
        threads: ["7"],
        takenBy: "7",
        filedBy: { kind: "thread", threadId: "7" },
      }),
    ];
    expect(linkedSeeds(tasks, "7").map(({ task: t, link }) => [t.id, link])).toEqual([
      ["working", "working"],
      ["newer", "worked"],
      ["older", "worked"],
      ["filed", "filed"],
    ]);
  });

  it("is empty for a thread with no seeds", () => {
    expect(linkedSeeds([task({ id: "a" })], "7")).toEqual([]);
  });
});
