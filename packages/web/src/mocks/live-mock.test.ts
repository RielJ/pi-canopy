import { describe, expect, it } from "vitest";
import { interruptMockRun } from "./live-mock";

describe("interruptMockRun", () => {
  it("ends the run in the view and on subscribed sockets only", () => {
    const sent: unknown[] = [];
    const other: unknown[] = [];
    const state = {
      threadViews: {
        t1: { entries: [], docs: { "pi.live": { run: { taskId: "x" } }, "pi.inbox": {} } },
      } as Record<string, unknown>,
      sockets: [
        { subscribed: new Set(["t1"]), send: (frame: unknown) => sent.push(frame) },
        { subscribed: new Set(["t2"]), send: (frame: unknown) => other.push(frame) },
      ],
    };
    interruptMockRun(state, "t1");
    expect(state.threadViews.t1).toEqual({ entries: [], docs: { "pi.inbox": {} } });
    expect(sent).toEqual([{ type: "thread.ops", id: "t1", ops: [["d", ["docs", "pi.live"]]] }]);
    expect(other).toEqual([]);
  });

  it("does nothing on an idle thread", () => {
    const sent: unknown[] = [];
    const state = {
      threadViews: { t1: { entries: [], docs: {} } } as Record<string, unknown>,
      sockets: [{ subscribed: new Set(["t1"]), send: (frame: unknown) => sent.push(frame) }],
    };
    interruptMockRun(state, "t1");
    expect(sent).toEqual([]);
  });
});
