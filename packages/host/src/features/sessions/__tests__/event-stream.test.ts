import { describe, expect, it } from "vitest";
import { EventStream } from "../event-stream";

function fill(stream: EventStream, count: number): void {
  for (let i = 0; i < count; i += 1) stream.push({ type: "message_update", i });
}

describe("EventStream", () => {
  it("numbers events from 1 for the session", () => {
    const stream = new EventStream("pt_a");
    fill(stream, 3);
    expect(stream.replay(0).events.map((event) => [event.sessionKey, event.seq])).toEqual([
      ["pt_a", 1],
      ["pt_a", 2],
      ["pt_a", 3],
    ]);
    expect(stream.lastSeq).toBe(3);
  });

  it("replays only what came after sinceSeq", () => {
    const stream = new EventStream("pt_a");
    fill(stream, 5);
    expect(stream.replay(3)).toEqual({
      events: [
        { sessionKey: "pt_a", seq: 4, event: { type: "message_update", i: 3 } },
        { sessionKey: "pt_a", seq: 5, event: { type: "message_update", i: 4 } },
      ],
    });
    expect(stream.replay(5)).toEqual({ events: [] });
    expect(stream.replay(9)).toEqual({ events: [] });
  });

  it("reports the range the buffer already dropped as a gap", () => {
    const stream = new EventStream("pt_a", { capacity: 3 });
    fill(stream, 7);
    const replay = stream.replay(2);
    expect(replay.gap).toEqual({ fromSeq: 3, toSeq: 4 });
    expect(replay.events.map((event) => event.seq)).toEqual([5, 6, 7]);
    // Asking from the oldest kept event's predecessor needs no gap.
    expect(stream.replay(4).gap).toBeUndefined();
  });

  it("continues the numbering after a reopen", () => {
    const stream = new EventStream("pt_a", { lastSeq: 41 });
    fill(stream, 1);
    expect(stream.replay(0)).toEqual({
      events: [{ sessionKey: "pt_a", seq: 42, event: { type: "message_update", i: 0 } }],
      gap: { fromSeq: 1, toSeq: 41 },
    });
  });
});
