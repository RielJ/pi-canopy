import type { TaskGraph, TaskGraphNode, TaskId } from "@earendil-works/pi-durable";
import { approvalKey } from "@pi-canopy/shared/threads/approval";
import { describe, expect, it } from "vitest";
import { pendingApprovals } from "./approval-tracker";

const request = { callId: "call-1", tool: "bash", reason: "It manages worktrees", detail: "x" };

function node(id: number, overrides: Partial<TaskGraphNode> = {}): TaskGraphNode {
  return {
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a test fixture's task id.
    id: id as TaskId,
    kind: "pi.tool",
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- a test fixture's conversation id.
    conversationId: 7 as TaskGraphNode["conversationId"],
    background: false,
    abortRequested: false,
    state: {
      status: "sleeping",
      phase: "call",
      signals: [{ signal: "canopy.approval", key: approvalKey(request) }],
    },
    conversations: [],
    ...overrides,
  };
}

function graph(...nodes: TaskGraphNode[]): TaskGraph {
  return { tasks: Object.fromEntries(nodes.map((each) => [String(each.id), each])) };
}

describe("pendingApprovals", () => {
  it("lists each task asleep on canopy.approval under its thread, by task id", () => {
    const found = pendingApprovals(graph(node(12), node(5)));
    expect(found.get("7")?.map((each) => each.taskId)).toEqual([5, 12]);
    expect(found.get("7")?.[0]).toMatchObject(request);
  });

  it("skips aborted tasks, other signals, bad keys and tasks that are not asleep", () => {
    const found = pendingApprovals(
      graph(
        node(1, { abortRequested: true }),
        node(2, { state: { status: "running", phase: "call" } }),
        node(3, {
          state: { status: "sleeping", phase: "call", signals: [{ signal: "other", key: "k" }] },
        }),
        node(4, {
          state: {
            status: "sleeping",
            phase: "call",
            signals: [{ signal: "canopy.approval", key: "not json" }],
          },
        }),
      ),
    );
    expect(found.size).toBe(0);
  });
});
