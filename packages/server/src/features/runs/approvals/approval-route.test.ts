/**
 * `POST /threads/:id/approvals` with a grant: the answered call resumes, the grant is recorded,
 * and calls of the same tree and tool that wait now are approved too.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { TaskId } from "@earendil-works/pi-durable";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { badRequest } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import { createApprovalGrants } from "./approval-grants";
import { registerApprovalRoute } from "./approval-route";
import type { ParkedCall } from "./approval-tracker";

/** Durable task ids are positive integers (dist/types.d.ts:16-24). */
function isTaskId(value: number): value is TaskId {
  return Number.isInteger(value) && value > 0;
}

function parked(taskId: number, tool: string): ParkedCall {
  if (!isTaskId(taskId)) throw new Error("not a task id");
  return { task: taskId, taskId, callId: `c${taskId}`, tool, reason: "outside", detail: "" };
}

/** Root r with children a and b, and an unrelated tree s. */
const THREADS = [
  { id: "r", doc: { rootId: "r" } },
  { id: "a", doc: { rootId: "r" } },
  { id: "b", doc: { rootId: "r" } },
  { id: "s", doc: { rootId: "s" } },
];

function app(waiting: Record<string, ParkedCall[]>) {
  const signalled: number[] = [];
  const grants = createApprovalGrants({
    thread: (id) => THREADS.find((each) => each.id === id)?.doc,
  });
  const api = new Hono<ApiEnv>();
  registerApprovalRoute({
    api,
    harness: {
      signal: async (task) => {
        signalled.push(task);
        return "delivered";
      },
    },
    projection: {
      thread: (id) => THREADS.find((each) => each.id === id),
      threads: () => THREADS,
    },
    approvals: { approvals: (id) => waiting[id] ?? [] },
    grants,
    invalid: badRequest,
    context: BACKGROUND_CONTEXT,
  });
  const post = (id: string, body: object) =>
    api.request(`/threads/${id}/approvals`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestId: "req-1", ...body }),
    });
  return { signalled, grants, post };
}

describe("POST /threads/:id/approvals with a grant", () => {
  it("approves the tree's waiting calls of the same tool, and later calls pass", async () => {
    const t = app({
      a: [parked(1, "edit")],
      b: [parked(2, "edit"), parked(3, "bash")],
      s: [parked(4, "edit")],
    });
    const response = await t.post("a", { taskId: 1, approve: true, grant: "15m" });
    expect(response.status).toBe(202);
    // b's edit is answered; b's bash (other tool) and s's edit (other tree) still wait.
    expect(t.signalled.toSorted()).toEqual([1, 2]);
    expect(t.grants.covers({ threadId: "r", tool: "edit" })).toBe(true);
    expect(t.grants.covers({ threadId: "s", tool: "edit" })).toBe(false);
  });

  it("records nothing for a one-off tool or a plain approval", async () => {
    const t = app({ a: [parked(1, "merge_feature"), parked(2, "edit")] });
    await t.post("a", { taskId: 1, approve: true, grant: "untilDone" });
    await t.post("a", { taskId: 2, approve: true });
    expect(t.signalled).toEqual([1, 2]);
    expect(t.grants.covers({ threadId: "a", tool: "merge_feature" })).toBe(false);
    expect(t.grants.covers({ threadId: "a", tool: "edit" })).toBe(false);
  });

  it("rejects a denial that carries a grant", async () => {
    const t = app({ a: [parked(1, "edit")] });
    const response = await t.post("a", { taskId: 1, approve: false, grant: "15m" });
    expect(response.status).toBe(400);
    expect(t.signalled).toEqual([]);
  });
});
