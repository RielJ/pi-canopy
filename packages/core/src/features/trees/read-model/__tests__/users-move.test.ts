import { expect, it } from "vitest";
import type { SessionActivity } from "@/features/harness/port/harness";
import { BackgroundRunIdSchema } from "@/features/harness/port/ids";
import type { ThreadRecord } from "../../records/thread-records";
import { turnResult } from "../users-move";
import { threadStatus } from "../views";
import { THREAD } from "./views-testing";

const result = (fields: Partial<ThreadRecord>, hasOpenChildren = false) =>
  turnResult(
    {
      ...THREAD,
      lastTurn: { by: "user", state: { kind: "completed", endedAt: 1 } },
      ...fields,
    },
    () => hasOpenChildren,
  )?.kind;
const byNode = { by: "node", state: { kind: "completed", endedAt: 1 } } as const;
const child = { parentId: "p", brief: "Do it.", role: "build" } as const;

it("is the user's move only when nobody else acts next", () => {
  expect(result({})).toBe("finished");
  expect(result({ parentId: "p", role: "build", lastTurn: byNode })).toBe("finished");
  expect(result({ ...child, role: "discuss", lastTurn: byNode })).toBe("finished");
  expect(result({ ...child, kind: "side_quest" })).toBe("finished");

  expect(result({}, true)).toBeUndefined();
  expect(result(child)).toBeUndefined();
  expect(result({ ...child, role: "discuss", reportedAt: 1 })).toBeUndefined();
  expect(result({ lastTurn: byNode })).toBeUndefined();
  expect(result({ lifecycle: "completed" })).toBeUndefined();
  expect(result({ runSettings: { needsYouMode: "ask_user" } })).toBeUndefined();
  expect(result({ lastTurn: null })).toBeUndefined();
});

it("does not show a finished turn while background work runs", () => {
  const turn = { kind: "finished" } as const;
  const run = { runId: BackgroundRunIdSchema.parse("b"), kind: "other", label: "tests" } as const;
  const background: SessionActivity = { kind: "background", runs: [run] };
  expect(threadStatus({ thread: THREAD, activity: background, turn }).kind).toBe("discussing");
  expect(threadStatus({ thread: THREAD, activity: { kind: "idle" }, turn })).toEqual({
    kind: "needs_you",
    cause: "turn_finished",
  });
});
