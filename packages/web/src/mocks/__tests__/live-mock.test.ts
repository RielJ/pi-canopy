import type { ServerMessage } from "@pi-canopy/shared/contract/sync/sync";
import { describe, expect, it } from "vitest";
import { interruptMockRun } from "../live-mock";
import { liveRow, textPart, userRow } from "../row-builder";
import { threadView } from "../thread-fixtures";

function runningView() {
  return threadView({
    entries: [userRow({ seq: 1, text: "go" }), liveRow({ seq: 2, parts: [textPart("half a")] })],
  });
}

describe("interruptMockRun", () => {
  it("ends the run in the view and on subscribed sockets only", () => {
    const sent: ServerMessage[] = [];
    const other: ServerMessage[] = [];
    const state = {
      threadViews: { t1: runningView() },
      sockets: [
        { subscribed: new Set(["t1"]), send: (frame: ServerMessage) => sent.push(frame) },
        { subscribed: new Set(["t2"]), send: (frame: ServerMessage) => other.push(frame) },
      ],
    };
    interruptMockRun(state, "t1");
    const keys = state.threadViews.t1?.rows.map((row) => row.key);
    expect(keys).toEqual(["u1", "a2"]);
    expect(state.threadViews.t1?.rows[1]).toMatchObject({
      kind: "assistant",
      end: "stopped",
      parts: [{ type: "text", markdown: "half a" }],
    });
    expect(sent.map((frame) => frame.type)).toEqual(["thread.rows", "thread.composer"]);
    expect(sent[0]).toMatchObject({ remove: ["live"], upsert: [{ key: "a2" }] });
    expect(other).toEqual([]);
  });

  it("does nothing on an idle thread", () => {
    const sent: ServerMessage[] = [];
    const state = {
      threadViews: { t1: threadView({ entries: [] }) },
      sockets: [{ subscribed: new Set(["t1"]), send: (frame: ServerMessage) => sent.push(frame) }],
    };
    interruptMockRun(state, "t1");
    expect(sent).toEqual([]);
  });
});
