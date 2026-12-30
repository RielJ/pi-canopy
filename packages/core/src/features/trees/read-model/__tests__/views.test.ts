import { describe, expect, it } from "vitest";
import type { SessionActivity } from "@/features/harness/port/harness";
import { TurnIdSchema } from "@/features/harness/port/ids";
import type { NodeWait } from "../../cards/node-waits";
import type { ThreadRecord, TreeRecord } from "../../records/thread-records";
import { chatRow, threadStatus, threadSummary, treeNode } from "../views";
import { THREAD as thread } from "./views-testing";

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

  it("says a quiet node is blocked while its blocked report stands", () => {
    const blocked = { ...thread, reportedAt: 1, reportResult: "blocked" as const };
    expect(threadStatus({ thread: blocked, activity: idle })).toEqual({ kind: "blocked" });
    expect(threadStatus({ thread: blocked, activity: running })).toEqual({ kind: "discussing" });
    const later = { ...blocked, reportedAt: null };
    expect(threadStatus({ thread: later, activity: idle })).toEqual({ kind: "idle" });
  });

  it("waits for its command below what someone must act on, and above a finished turn", () => {
    const status = (fields: Partial<Parameters<typeof threadStatus>[0]>) =>
      threadStatus({
        thread,
        activity: idle,
        awaitsCommand: true,
        turn: { kind: "finished" },
        ...fields,
      }).kind;
    expect(status({})).toBe("waiting_on_command");
    expect(status({ started: { settled: 0, total: 1 } })).toBe("waiting_on_command");
    expect(status({ awaitsCommand: false })).toBe("needs_you");
    expect(status({ activity: running })).toBe("discussing");
    expect(status({ wait: { kind: "user", cause: "ask_user" } as NodeWait })).toBe("needs_you");
    expect(status({ turn: { kind: "failed", reason: "No model" } })).toBe("failed");
    const blocked = { ...thread, reportedAt: 1, reportResult: "blocked" as const };
    expect(status({ thread: blocked })).toBe("blocked");
  });

  it("says a draft waits to start only when nothing more urgent holds", () => {
    const draft = { ...thread, lifecycle: "draft" as const };
    const status = (fields: Partial<Parameters<typeof threadStatus>[0]>) =>
      threadStatus({ thread: draft, activity: idle, waitsToStart: true, ...fields }).kind;
    expect(status({})).toBe("waiting_on_sibling");
    expect(status({ waitsToStart: false })).toBe("idle");
    expect(status({ activity: running })).toBe("discussing");
    expect(status({ thread: { ...draft, archived: true } })).toBe("archived");
    expect(status({ thread: { ...draft, lifecycle: "dropped" } })).toBe("dropped");
  });
});

const tree: TreeRecord = {
  id: "t1",
  harness: "pi",
  projectId: null,
  driverId: null,
  buildChoice: null,
  splitsUnasked: false,
  repo: { path: "/repo", baseBranch: "main", baseSha: "abc" },
  title: "Head",
  closed: null,
  createdAt: 1,
};

describe("chatRow", () => {
  const rowOf = (fields: Partial<ThreadRecord>) => {
    const node = { ...thread, ...fields };
    const summary = threadSummary({ thread: node, shortId: node.id, status: { kind: "idle" } });
    return chatRow({ summary, thread: node, tree });
  };

  it("has the node it comes after, whatever else it waits on", () => {
    expect(rowOf({ afterId: "b", dependsOn: ["b", "a"] }).afterId).toBe("b");
    expect(rowOf({ dependsOn: ["a"] })).not.toHaveProperty("afterId");
    expect(rowOf({ afterId: "b", startedEarly: true }).startedEarly).toBe(true);
  });
});

describe("treeNode", () => {
  const groupOf = (fields: Partial<ThreadRecord>): string | null => {
    const node = { ...thread, ...fields };
    const summary = threadSummary({ thread: node, shortId: node.id, status: { kind: "idle" } });
    return treeNode({ summary, thread: node, tree, threads: [node] }).forkGroupId;
  };

  it("groups the user's forks of one node, and not a head, a proposed child or a side quest", () => {
    const fork = { kind: "fork", parentId: "t1" } as const;
    const group = groupOf({ ...fork, id: "f1" });
    expect(group).not.toBeNull();
    expect(groupOf({ ...fork, id: "f2" })).toBe(group);
    expect(groupOf({ ...fork, id: "f3", parentId: "f1" })).not.toBe(group);
    expect(groupOf({ ...fork, id: "c1", brief: "Do it." })).toBeNull();
    // Its brief is still being written.
    expect(groupOf({ ...fork, id: "q1", kind: "side_quest" })).toBeNull();
    expect(groupOf({})).toBeNull();
  });
});
