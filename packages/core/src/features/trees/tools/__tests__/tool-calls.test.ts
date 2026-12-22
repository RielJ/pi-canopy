/** A canopy tool call runs at most once per `callId`, and its result commits with its writes. */
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { RecordChange } from "../../records/thread-records";
import {
  createWorktreeFixture,
  type WorktreeFixture,
} from "../../worktrees/__tests__/worktree-testing";
import { defineNodeTool, toolText } from "../define-tool";
import { createToolCalls, INTERRUPTED_TEXT } from "../tool-calls";

let fx: WorktreeFixture;
beforeEach(async () => {
  fx = await createWorktreeFixture();
});
afterEach(() => fx.close());

const signal = new AbortController().signal;

/** Adds one message to the caller's count; `fail` throws after the write. */
function bindCounter(afterCommit = vi.fn<() => Promise<void>>(async () => {})) {
  const tool = defineNodeTool({
    name: "count",
    description: "Count.",
    args: z.strictObject({ by: z.int().min(1), fail: z.boolean().optional() }),
    execute({ by, fail }, { threadId }) {
      const before = fx.records.getThread(threadId)?.messageCount ?? 0;
      fx.records.updateThread({ id: threadId, patch: { messageCount: before + by } });
      if (fail === true) throw new Error("broke after the write");
      return { ...toolText(`now ${before + by}`), afterCommit };
    },
  });
  const calls = createToolCalls({
    store: fx.store,
    records: fx.records,
    log: pino({ level: "silent" }),
  });
  return { bound: calls.bind({ tool, threadId: fx.headId }), afterCommit };
}

const count = () => fx.records.getThread(fx.headId)?.messageCount;

describe("tool calls", () => {
  it("hands the harness a plain JSON Schema", () => {
    expect(bindCounter().bound.parameters).toMatchObject({
      type: "object",
      required: ["by"],
      additionalProperties: false,
    });
    expect(bindCounter().bound.parameters).not.toHaveProperty("$schema");
  });

  it("answers a replayed callId with the stored result and no second effect", async () => {
    const { bound, afterCommit } = bindCounter();
    const first = await bound.execute({ callId: "c1", input: { by: 2 }, signal });
    const again = await bindCounter(afterCommit).bound.execute({
      callId: "c1",
      input: { by: 2 },
      signal,
    });
    expect(first).toEqual({ kind: "ok", text: "now 2" });
    expect(again).toEqual(first);
    expect(count()).toBe(2);
    expect(afterCommit).toHaveBeenCalledTimes(1);
  });

  it("does not run a call again that started and never finished", async () => {
    fx.store.db
      .prepare(
        "INSERT INTO tool_calls (thread_id, call_id, tool, state, started_at) VALUES (?, ?, ?, 'started', 1)",
      )
      .run(fx.headId, "c1", "count");
    const result = await bindCounter().bound.execute({ callId: "c1", input: { by: 2 }, signal });
    expect(result).toEqual({ kind: "error", text: INTERRUPTED_TEXT });
    expect(count()).toBe(0);
  });

  it("rolls a throwing call back, tells no listener, and lets it be sent again", async () => {
    const changes: RecordChange[] = [];
    fx.records.onChange((change) => changes.push(change));
    const { bound } = bindCounter();
    await expect(
      bound.execute({ callId: "c1", input: { by: 2, fail: true }, signal }),
    ).rejects.toThrow("broke after the write");
    expect(count()).toBe(0);
    expect(changes).toEqual([]);
    await bound.execute({ callId: "c1", input: { by: 2 }, signal });
    expect(count()).toBe(2);
    expect(changes).toHaveLength(1);
  });

  it("refuses input that does not fit the schema", async () => {
    const result = await bindCounter().bound.execute({ callId: "c1", input: { by: 0 }, signal });
    expect(result.kind).toBe("error");
    expect(count()).toBe(0);
  });
});
