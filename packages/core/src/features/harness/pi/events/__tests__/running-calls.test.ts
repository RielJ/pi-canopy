/** Which calls the mapper says run, for a transcript that is read in the middle of a turn. */
import { expect, it } from "vitest";
import type { HarnessEvent } from "@/features/harness/port/events";
import { RequestIdSchema, SessionIdSchema, TurnIdSchema } from "@/features/harness/port/ids";
import { transcriptFromEntries } from "../../transcript/pi-transcript";
import { PiEventMapper } from "../event-mapper";

const turn = { turnId: TurnIdSchema.parse("turn1"), requestId: RequestIdSchema.parse("r1") };

const saved = [
  { id: "u1", parentId: null, message: { role: "user", content: "go" } },
  {
    id: "a1",
    parentId: "u1",
    message: {
      role: "assistant",
      content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "src/a.ts" } }],
      stopReason: "toolUse",
    },
  },
].map((entry, index) => ({
  ordinal: index + 1,
  entry: { type: "message", timestamp: new Date(index).toISOString(), ...entry },
}));

function mapper() {
  const events: HarnessEvent[] = [];
  const made = new PiEventMapper({
    entries: saved,
    cwd: "/repo",
    sessionId: () => SessionIdSchema.parse("s1"),
    emit: (event) => events.push(event),
    onTurn: () => {},
    isStopping: () => false,
    warn: () => {},
  });
  const statuses = () =>
    transcriptFromEntries({
      entries: saved,
      cwd: "/repo",
      isRunning: (callId) => made.isRunning(callId),
    }).flatMap((entry) =>
      entry.kind === "assistant"
        ? entry.parts.flatMap((part) => (part.type === "toolCall" ? [part.status] : []))
        : [],
    );
  return { made, events, statuses };
}

const ended = {
  type: "tool_execution_end",
  toolCallId: "c1",
  toolName: "read",
  result: { content: [{ type: "text", text: "x" }] },
  isError: false,
};

it("reads a call as running from its start to its end", () => {
  const { made, statuses } = mapper();
  expect(statuses()).toEqual(["unanswered"]);
  made.adopt(turn);
  expect(statuses()).toEqual(["running"]);
  made.handle(ended);
  expect(statuses()).toEqual(["unanswered"]);
});

it("a call that ran over a server restart ends with its arguments and paths", () => {
  const { made, events } = mapper();
  made.adopt(turn);
  made.handle(ended);
  expect(events).toMatchObject([
    {
      type: "toolCallEnded",
      call: { id: "c1", status: "done", paths: ["src/a.ts"], args: { path: "src/a.ts" } },
    },
  ]);
});
