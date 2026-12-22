import { describe, expect, it } from "vitest";
import type { SessionActivity } from "@/features/harness/port/harness";
import { TurnIdSchema } from "@/features/harness/port/ids";
import type { ThreadRecord } from "../../records/thread-records";
import { threadStatus } from "../views";

const thread: ThreadRecord = {
  id: "t1",
  treeId: "t1",
  parentId: null,
  kind: "head",
  title: "Head",
  mode: "discuss",
  role: "lead",
  lifecycle: "active",
  archived: false,
  tags: [],
  runSettings: {},
  brief: null,
  worktreePath: null,
  sessionId: null,
  messageCount: 0,
  dependsOn: [],
  order: 0,
  owns: [],
  reportedAt: null,
  createdAt: 1,
  lastActivityAt: 1,
};

const idle: SessionActivity = { kind: "idle" };
const running: SessionActivity = { kind: "running", turnId: TurnIdSchema.parse("turn-1") };

describe("threadStatus", () => {
  it("reads archived, dropped and done from the record before activity", () => {
    expect(threadStatus({ thread: { ...thread, archived: true }, activity: running })).toEqual({
      kind: "archived",
    });
    expect(
      threadStatus({ thread: { ...thread, lifecycle: "dropped" }, activity: running }),
    ).toEqual({ kind: "dropped" });
    expect(threadStatus({ thread: { ...thread, lifecycle: "completed" }, activity: idle })).toEqual(
      { kind: "done" },
    );
  });

  it("reads discussing or building from a running session and the mode", () => {
    expect(threadStatus({ thread, activity: running })).toEqual({ kind: "discussing" });
    expect(threadStatus({ thread: { ...thread, mode: "build" }, activity: running })).toEqual({
      kind: "building",
    });
    expect(threadStatus({ thread, activity: idle })).toEqual({ kind: "idle" });
  });
});
