import { describe, expect, it } from "vitest";
import type { TurnEntry, TurnSubmission } from "./collect-turns";
import {
  latestTodosOf,
  modelLimitsFrom,
  NO_SKILLS,
  readPathsOf,
  threadStatsOf,
} from "./thread-stats";

function user(id: number, timestamp: number): TurnEntry {
  return { id, model: [{ role: "user", content: "go", timestamp }] };
}

function assistant(
  id: number,
  timestamp: number,
  opts: { tools?: string[]; input?: number; output?: number; model?: string } = {},
): TurnEntry {
  return {
    id,
    model: [
      {
        role: "assistant",
        provider: "anthropic",
        model: opts.model ?? "claude-opus-5-5",
        content: (opts.tools ?? []).map((name, index) => ({
          type: "toolCall",
          name,
          id: `c${id}-${index}`,
        })),
        usage: {
          input: opts.input ?? 10,
          output: opts.output ?? 5,
          cacheRead: 100,
          cacheWrite: 20,
          cost: { total: 0.25 },
        },
        timestamp,
      },
    ],
  };
}

function input(entry: number, answer: number): TurnSubmission {
  return { type: "input", requestId: "uuid", entry, answer };
}

const base = {
  threadId: "7",
  mode: "build" as const,
  owns: undefined,
  limitsOf: () => ({ window: 200_000, compactAt: 147_232 }),
  skills: NO_SKILLS,
};

describe("modelLimitsFrom", () => {
  const models = {
    getModel: (provider: string, id: string) =>
      provider === "anthropic" && id === "opus" ? { contextWindow: 200_000 } : undefined,
  };

  it("starts compaction at window − reserveTokens − backgroundTokens", () => {
    const limitsOf = modelLimitsFrom({
      models,
      modelConfig: { compaction: { reserveTokens: 20_000, backgroundTokens: 30_000 } },
    });
    expect(limitsOf({ provider: "anthropic", model: "opus" })).toEqual({
      window: 200_000,
      compactAt: 150_000,
    });
  });

  it("has no compaction point when compaction is off or the model is unknown", () => {
    const off = modelLimitsFrom({ models, modelConfig: { compaction: { enabled: false } } });
    expect(off({ provider: "anthropic", model: "opus" })).toEqual({
      window: 200_000,
      compactAt: null,
    });
    expect(off({ provider: "openai", model: "nope" })).toEqual({ window: null, compactAt: null });
  });
});

describe("readPathsOf", () => {
  it("lists the read tool's paths in order and skips other tools and bad arguments", () => {
    const call = (name: string, args: unknown) => ({ type: "toolCall", name, arguments: args });
    const entry = (id: number, content: unknown[]): TurnEntry => ({
      id,
      model: [
        {
          role: "assistant",
          provider: "anthropic",
          model: "opus",
          content,
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
          timestamp: id,
        },
      ],
    });
    expect(
      readPathsOf([
        entry(1, [
          call("read", { path: ".agents/skills/tdd/SKILL.md" }),
          call("rg", { path: "x" }),
        ]),
        entry(2, [call("read", { offset: 3 }), call("read", { path: "/a/SKILL.md" })]),
      ]),
    ).toEqual([".agents/skills/tdd/SKILL.md", "/a/SKILL.md"]);
  });
});

describe("latestTodosOf", () => {
  it("returns the latest valid todo_write list and skips an invalid later call", () => {
    const call = (args: unknown) => ({ type: "toolCall", name: "todo_write", arguments: args });
    const entry = (id: number, content: unknown[]): TurnEntry => ({
      id,
      model: [
        {
          role: "assistant",
          provider: "anthropic",
          model: "opus",
          content,
          usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
          timestamp: id,
        },
      ],
    });
    const first = { items: [{ content: "Parse", status: "in_progress" }] };
    const second = {
      items: [
        { content: "Parse", status: "done" },
        { content: "Render", status: "in_progress" },
      ],
    };
    const twoInProgress = {
      items: [
        { content: "A", status: "in_progress" },
        { content: "B", status: "in_progress" },
      ],
    };
    expect(latestTodosOf([])).toBeNull();
    expect(
      latestTodosOf([
        entry(1, [call(first)]),
        entry(2, [call(second)]),
        entry(3, [call(twoInProgress)]),
      ]),
    ).toEqual(second.items);
  });
});

describe("threadStatsOf", () => {
  it("totals usage, counts tool calls largest first, and times each turn", () => {
    const stats = threadStatsOf({
      ...base,
      submissions: [input(1, 3), input(4, 5)],
      entries: [
        user(1, 1_000),
        assistant(2, 2_000, { tools: ["rg", "read", "rg"] }),
        assistant(3, 4_000, { tools: ["edit"] }),
        user(4, 10_000),
        assistant(5, 12_500, { tools: ["read", "rg"], model: "claude-sonnet-5-5" }),
      ],
    });
    expect(stats.usage).toEqual({
      requests: 3,
      input: 30,
      output: 15,
      cacheRead: 300,
      cacheWrite: 60,
      cost: 0.75,
    });
    expect(stats.toolCalls).toEqual([
      { name: "rg", count: 3 },
      { name: "read", count: 2 },
      { name: "edit", count: 1 },
    ]);
    expect(stats.turns).toBe(2);
    expect(stats.workingMs).toBe(3_000 + 2_500);
    expect(stats.lastRunAt).toBe(12_500);
    expect(stats.context).toEqual({
      tokens: 10 + 5 + 100 + 20,
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      window: 200_000,
      compactAt: 147_232,
    });
  });

  it("takes the context from the last request that reported usage", () => {
    const failed: TurnEntry = {
      id: 3,
      model: [
        {
          role: "assistant",
          provider: "anthropic",
          model: "claude-opus-5-5",
          content: [],
          usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: { total: 0 } },
          timestamp: 3_000,
        },
      ],
    };
    const stats = threadStatsOf({
      ...base,
      submissions: [input(1, 3)],
      entries: [user(1, 1_000), assistant(2, 2_000, { input: 1_000 }), failed],
    });
    expect(stats.context?.tokens).toBe(1_000 + 5 + 100 + 20);
  });

  it("reports a thread that never ran with null context and times", () => {
    const stats = threadStatsOf({ ...base, submissions: [], entries: [], owns: [] });
    expect(stats).toEqual({
      context: null,
      usage: { requests: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 },
      toolCalls: [],
      turns: 0,
      workingMs: 0,
      lastRunAt: null,
      owns: null,
      skills: { picked: [], read: [], missing: [] },
      todos: null,
    });
  });

  it("passes the plan node's owns through", () => {
    const stats = threadStatsOf({
      ...base,
      submissions: [],
      entries: [],
      owns: ["src/features/trip-editor/**"],
    });
    expect(stats.owns).toEqual(["src/features/trip-editor/**"]);
  });
});
