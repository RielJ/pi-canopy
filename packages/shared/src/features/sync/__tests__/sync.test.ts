import { describe, expect, it } from "vitest";
import { ClientMessageSchema, ServerMessageSchema } from "../sync";

describe("ServerMessageSchema", () => {
  it("discriminates on type: rows upsert", () => {
    const msg = ServerMessageSchema.parse({
      type: "thread.rows",
      id: "t1",
      upsert: [{ key: "q:1", seq: 5, kind: "queued", mode: "followUp", text: "x", imageCount: 0 }],
      remove: ["l:1"],
    });
    expect(msg.type).toBe("thread.rows");
  });

  it("parses live text append and tool output", () => {
    const stream = ServerMessageSchema.parse({
      type: "thread.stream",
      id: "t1",
      key: "l:1",
      part: 0,
      append: "hel",
    });
    const out = ServerMessageSchema.parse({
      type: "thread.toolOutput",
      id: "t1",
      callId: "c1",
      append: "line\n",
      replace: false,
      droppedLines: 0,
    });
    expect([stream.type, out.type]).toEqual(["thread.stream", "thread.toolOutput"]);
  });

  it("thread.stream carries no field: only text streams", () => {
    const stream = ServerMessageSchema.parse({
      type: "thread.stream",
      id: "t1",
      key: "l:1",
      part: 1,
      field: "argsSummary",
      append: "x",
    });
    expect(stream).not.toHaveProperty("field");
  });

  it("thread.toolOutput requires replace and keeps its value", () => {
    const base = {
      type: "thread.toolOutput",
      id: "t1",
      callId: "c1",
      append: "all",
      droppedLines: 2,
    };
    expect(ServerMessageSchema.safeParse(base).success).toBe(false);
    const out = ServerMessageSchema.parse({ ...base, replace: true });
    expect(out).toMatchObject({ replace: true });
  });

  it("parses an error message", () => {
    const msg = ServerMessageSchema.parse({ type: "error", code: "not_found", message: "no" });
    expect(msg.type).toBe("error");
  });

  it("rejects an unknown type", () => {
    expect(ServerMessageSchema.safeParse({ type: "thread.entries", id: "t1" }).success).toBe(false);
  });

  it("rejects a known type with the wrong payload", () => {
    expect(
      ServerMessageSchema.safeParse({ type: "thread.stream", id: "t1", key: "l:1", append: "x" })
        .success,
    ).toBe(false);
    expect(
      ServerMessageSchema.safeParse({
        type: "thread.stream",
        id: "t1",
        key: "l:1",
        part: -1,
        append: "x",
      }).success,
    ).toBe(false);
  });

  it("rejects a thread.rows upsert holding a bad row", () => {
    expect(
      ServerMessageSchema.safeParse({
        type: "thread.rows",
        id: "t1",
        upsert: [{ key: "x", seq: 1, kind: "nope" }],
        remove: [],
      }).success,
    ).toBe(false);
  });
});

describe("ClientMessageSchema", () => {
  it("parses a thread subscribe with a resume key", () => {
    const msg = ClientMessageSchema.parse({
      type: "subscribe",
      subscription: { topic: "thread", id: "t1", fromKey: "a:9" },
    });
    expect(msg.type).toBe("subscribe");
  });

  it("rejects an unknown topic", () => {
    expect(
      ClientMessageSchema.safeParse({ type: "subscribe", subscription: { topic: "entries" } })
        .success,
    ).toBe(false);
  });
});
