import { ServerMessageSchema, type ServerMessage } from "@pi-canopy/shared/contract/sync/sync";
import { describe, expect, it } from "vitest";
import { createThreadSync } from "@/features/sync/thread-store";
import { streamFakeReply } from "../fake-reply";
import { assistantRow, textPart, userRow } from "../row-builder";
import { snapshotMessage, threadView } from "../thread-fixtures";

/** A thread store fed the way the web's sync client feeds it, plus the frames the mock sent. */
function subscribed(threadId: string) {
  const views = {
    [threadId]: threadView({
      entries: [userRow({ seq: 1, text: "hi" }), assistantRow({ seq: 2, parts: [textPart("yo")] })],
    }),
  };
  const sync = createThreadSync(threadId);
  const frames: ServerMessage[] = [];
  const snapshot = snapshotMessage(threadId, views[threadId]!);
  sync.applySnapshot(snapshot);
  const broadcast = (frame: ServerMessage) => {
    frames.push(ServerMessageSchema.parse(frame));
    switch (frame.type) {
      case "thread.rows":
        sync.applyRows(frame);
        break;
      case "thread.stream":
        sync.applyStream(frame);
        break;
      case "thread.toolOutput":
        sync.applyToolOutput(frame);
        break;
      case "thread.composer":
        sync.applyComposer(frame);
        break;
      default:
        throw new Error(`unexpected ${frame.type}`);
    }
  };
  return { views, sync, frames, broadcast };
}

describe("streamFakeReply", () => {
  it("streams a reply as contract messages and ends with the saved assistant row", async () => {
    const { views, sync, frames, broadcast } = subscribed("t1");
    await streamFakeReply({
      views,
      threadId: "t1",
      message: { text: "next?" },
      broadcast,
      stepMs: 0,
      replyText: "one two three",
    });

    expect(frames.map((frame) => frame.type)).toEqual([
      "thread.rows", // user row
      "thread.composer", // running
      "thread.rows", // live row with an empty text part
      "thread.stream",
      "thread.stream",
      "thread.stream",
      "thread.rows", // live key out, assistant row in
      "thread.composer", // idle
    ]);
    const last = frames.at(-2);
    expect(last).toMatchObject({ remove: ["live"], upsert: [{ key: "a4", kind: "assistant" }] });

    const state = sync.store.getState();
    expect(state.rows.map((row) => row.key)).toEqual(["u1", "a2", "u3", "a4"]);
    expect(state.rows[2]).toMatchObject({ kind: "user", parts: [{ markdown: "next?" }] });
    expect(state.rows[3]).toMatchObject({
      kind: "assistant",
      end: "done",
      turnEnd: true,
      parts: [{ type: "text", markdown: "one two three" }],
    });
    expect(state.streamed.size).toBe(0);
    expect(state.composer?.running).toBe(false);
    expect(views.t1?.rows.map((row) => row.key)).toEqual(["u1", "a2", "u3", "a4"]);
  });

  it("streams text into the live row until the saved row replaces it", async () => {
    const { sync, views, broadcast } = subscribed("t1");
    let sawLive = "";
    const wrapped = (frame: ServerMessage) => {
      broadcast(frame);
      const live = sync.store.getState().streamed.get("live")?.[0];
      if (frame.type === "thread.stream" && live?.type === "text") sawLive = live.markdown;
    };
    await streamFakeReply({
      views,
      threadId: "t1",
      message: { text: "x" },
      broadcast: wrapped,
      stepMs: 0,
      replyText: "a b",
    });
    expect(sawLive).toBe("a b");
  });

  it("runs a tool: output with replace, then the finished call in the saved row", async () => {
    const { views, sync, frames, broadcast } = subscribed("t1");
    await streamFakeReply({
      views,
      threadId: "t1",
      message: { text: "run it" },
      broadcast,
      stepMs: 0,
      replyText: "done",
      tool: { name: "bash", args: { command: "pnpm test" }, output: "63 passed" },
    });

    expect(frames.find((frame) => frame.type === "thread.toolOutput")).toMatchObject({
      replace: true,
      append: "63 passed",
    });
    const state = sync.store.getState();
    expect(state.toolOutput.size).toBe(0);
    expect(state.rows.at(-1)).toMatchObject({
      kind: "assistant",
      parts: [
        { type: "toolCall", kind: "shell", status: "done", result: { text: "63 passed" } },
        { type: "text", markdown: "done" },
      ],
    });
  });

  it("does nothing for an unknown thread", async () => {
    const frames: ServerMessage[] = [];
    await streamFakeReply({
      views: {},
      threadId: "nope",
      message: { text: "x" },
      broadcast: (frame) => frames.push(frame),
      stepMs: 0,
    });
    expect(frames).toEqual([]);
  });
});
