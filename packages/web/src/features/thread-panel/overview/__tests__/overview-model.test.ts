import type { TaskRow } from "@pi-canopy/shared/contract/tasks/task";
import { describe, expect, it } from "vitest";
import {
  cacheHitPercent,
  contextBar,
  formatReadout,
  linkedSeeds,
  promptMix,
  shortOwn,
  totalCalls,
} from "../overview-model";

const model = { model: "anthropic/opus" };

describe("contextBar", () => {
  it("shows the prompt over the window, where compaction starts, and how far off it is", () => {
    expect(contextBar({ ...model, tokens: 86_400, window: 200_000, compactAt: 147_232 })).toEqual({
      percent: 43,
      tokens: "86.4k",
      window: "200k",
      compactMarker: 74,
      compactAt: "147.2k",
      untilCompaction: "60.8k",
      compactionSoon: false,
    });
  });

  it("warns once the prompt passes the compaction point, with nothing left to count down", () => {
    expect(
      contextBar({ ...model, tokens: 150_000, window: 200_000, compactAt: 147_232 }),
    ).toMatchObject({ percent: 75, untilCompaction: null, compactionSoon: true });
  });

  it("has no percentage without a window and no marker without a compaction point", () => {
    expect(contextBar({ ...model, tokens: 9_600, window: null, compactAt: null })).toEqual({
      percent: null,
      tokens: "9.6k",
      window: null,
      compactMarker: null,
      compactAt: null,
      untilCompaction: null,
      compactionSoon: false,
    });
  });
});

describe("formatReadout", () => {
  it("keeps one decimal from 10k up to the millions", () => {
    expect([950, 9_600, 86_400, 200_000, 1_234_000].map(formatReadout)).toEqual([
      "950",
      "9.6k",
      "86.4k",
      "200k",
      "1.2M",
    ]);
  });
});

describe("promptMix", () => {
  const usage = {
    requests: 6,
    input: 18_200,
    output: 9_400,
    cacheRead: 1_200_000,
    cacheWrite: 64_300,
    cost: 1.84,
  };

  it("splits what was sent into cache read, cache write and uncached input, in that order", () => {
    expect(promptMix(usage).map((part) => [part.kind, part.tokens])).toEqual([
      ["cacheRead", 1_200_000],
      ["cacheWrite", 64_300],
      ["input", 18_200],
    ]);
  });

  it("is empty before anything was sent", () => {
    expect(promptMix({ ...usage, input: 0, cacheRead: 0, cacheWrite: 0 })).toEqual([]);
  });

  it("leaves out a kind the harness does not report", () => {
    const parts = promptMix({ ...usage, cacheRead: null, cacheWrite: null });
    expect(parts.map((part) => part.kind)).toEqual(["input"]);
  });
});

describe("shortOwn", () => {
  it("drops the package and features prefix and names the package", () => {
    expect(shortOwn("packages/web/src/features/chat-list/**")).toEqual({
      package: "web",
      short: "chat-list/**",
      folder: true,
    });
    expect(shortOwn("packages/shared/src/threads/chat-list-item.ts")).toEqual({
      package: "shared",
      short: "threads/chat-list-item.ts",
      folder: false,
    });
  });

  it("keeps a glob outside a package as it is", () => {
    expect(shortOwn("docs/*.md")).toEqual({ package: null, short: "docs/*.md", folder: true });
    expect(shortOwn("justfile")).toEqual({ package: null, short: "justfile", folder: false });
  });
});

describe("cacheHitPercent", () => {
  it("is cache read over all input sent", () => {
    const usage = { requests: 2, input: 100, output: 5, cacheRead: 700, cacheWrite: 200, cost: 0 };
    expect(cacheHitPercent(usage)).toBe(70);
    expect(cacheHitPercent({ ...usage, input: 0, cacheRead: 0, cacheWrite: 0 })).toBeNull();
    expect(cacheHitPercent({ ...usage, cacheRead: null })).toBeNull();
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
