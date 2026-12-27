import { expect, it } from "vitest";
import type { HarnessEvent } from "@/features/harness/port/events";
import {
  EntryKeySchema,
  RequestIdSchema,
  SessionIdSchema,
  TurnIdSchema,
} from "@/features/harness/port/ids";
import { isFromUser, isResume } from "../../sessions/node-outbox";
import { type LastTurn, lastTurnAfter } from "../last-turn";

const ids = { sessionId: SessionIdSchema.parse("s"), turnId: TurnIdSchema.parse("t") };
const started: HarnessEvent = {
  type: "turnStarted",
  ...ids,
  requestId: RequestIdSchema.parse("start"),
};
const message = (id: string): HarnessEvent => ({
  type: "userMessage",
  ...ids,
  requestId: RequestIdSchema.parse(id),
  parts: [],
  entry: { kind: "user", key: EntryKeySchema.parse("e"), parts: [] },
});
const ended = (outcome: Extract<HarnessEvent, { type: "turnEnded" }>["outcome"]): HarnessEvent => ({
  type: "turnEnded",
  ...ids,
  outcome,
});
const after = (...events: HarnessEvent[]): LastTurn | null =>
  events.reduce<LastTurn | null>(
    (turn, event) => lastTurnAfter(turn, event, { isFromUser, isResume, now: () => 7 }),
    null,
  );
const done = ended({ kind: "completed" });

it("knows who a turn was for", () => {
  const node = message("node-outbox:report:1");
  expect(after(started, message("r1"), done)).toEqual({
    by: "user",
    state: { kind: "completed", endedAt: 7 },
  });
  expect(after(started, node, done)?.by).toBe("node");
  expect(after(started, message("node-outbox:ask-user:1"), done)?.by).toBe("user");
  // A steer from the user makes the turn theirs; one from a node does not take it away.
  expect(after(started, node, message("r1"), done)?.by).toBe("user");
  expect(after(started, message("r1"), node, done)?.by).toBe("user");
  // The next turn is judged by its own message, and a retry by the turn it repeats.
  expect(after(started, message("r1"), done, started, node, done)?.by).toBe("node");
  expect(after(started, node, done, started, done)?.by).toBe("node");
});

it("keeps how the turn ended", () => {
  expect(after(started, ended({ kind: "failed", message: "no" }))?.state).toEqual({
    kind: "failed",
    message: "no",
  });
  expect(after(started, ended({ kind: "aborted" }))?.state).toEqual({ kind: "aborted" });
});
