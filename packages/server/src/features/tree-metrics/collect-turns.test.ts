import { describe, expect, it } from "vitest";
import { AUTO_START_REQUEST_PREFIX } from "@/features/threads/lifecycle/auto-start";
import { buildThreadTurns, type TurnEntry, type TurnSubmission } from "./collect-turns";

function user(id: number, text: string, timestamp: number): TurnEntry {
  return { id, model: [{ role: "user", content: text, timestamp }] };
}

function assistant(
  id: number,
  timestamp: number,
  opts: { cost?: number; tool?: string } = {},
): TurnEntry {
  const content = opts.tool === undefined ? [] : [{ type: "toolCall", name: opts.tool, id: "c1" }];
  return {
    id,
    model: [
      {
        role: "assistant",
        content,
        usage: {
          input: 10,
          output: 5,
          cacheRead: 100,
          cacheWrite: 0,
          cost: { total: opts.cost ?? 0.01 },
        },
        timestamp,
      },
    ],
  };
}

function input(entry: number, answer: number | undefined, requestId = "uuid"): TurnSubmission {
  return { type: "input", requestId, entry, answer };
}

describe("buildThreadTurns", () => {
  it("splits entries into turns by each input's entry and answer", () => {
    const result = buildThreadTurns({
      threadId: "7",
      head: false,
      mode: "build",
      submissions: [input(1, 3, `${AUTO_START_REQUEST_PREFIX}7`), input(4, 5)],
      entries: [
        user(1, "brief", 1_000),
        assistant(2, 2_000),
        assistant(3, 3_000, { cost: 0.5 }),
        user(4, "follow up", 10_000),
        assistant(5, 11_000),
      ],
    });
    expect(result.turns.map((turn) => turn.kind)).toEqual(["build", "user"]);
    expect(result.turns[0]?.startedAt).toBe(1_000);
    expect(result.turns[0]?.requests.map((r) => r.cost)).toEqual([0.01, 0.5]);
    expect(result.turns[1]?.requests).toHaveLength(1);
  });

  it("times a continue turn from its first assistant message", () => {
    const result = buildThreadTurns({
      threadId: "7",
      head: true,
      mode: "discuss",
      submissions: [
        input(1, 2),
        { type: "continue", requestId: undefined, entry: undefined, answer: 4 },
      ],
      entries: [
        user(1, "hi", 1_000),
        assistant(2, 2_000),
        assistant(3, 5_000),
        assistant(4, 6_000),
      ],
    });
    expect(result.turns).toHaveLength(2);
    expect(result.turns[1]?.startedAt).toBe(5_000);
    expect(result.turns[1]?.requests).toHaveLength(2);
  });

  it("marks an ask_user call and drops a turn that never ran", () => {
    const result = buildThreadTurns({
      threadId: "7",
      head: true,
      mode: "discuss",
      submissions: [input(1, 2), input(9, undefined)],
      entries: [user(1, "plan this", 1_000), assistant(2, 2_000, { tool: "ask_user" })],
    });
    expect(result.turns).toHaveLength(1);
    expect(result.turns[0]?.requests[0]?.asksUser).toBe(true);
  });

  it("ignores entries that are not model messages", () => {
    const result = buildThreadTurns({
      threadId: "7",
      head: true,
      mode: "discuss",
      submissions: [input(1, 3)],
      entries: [user(1, "hi", 1_000), { id: 2 }, assistant(3, 2_000)],
    });
    expect(result.turns[0]?.requests).toHaveLength(1);
  });
});
