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
import {
  type PiApprovals,
  registerApprovalRoute,
  type SaveRunCommandResult,
} from "./approval-route";
import type { ParkedCall } from "./approval-tracker";

/** Durable task ids are positive integers (dist/types.d.ts:16-24). */
function isTaskId(value: number): value is TaskId {
  return Number.isInteger(value) && value > 0;
}

function parked(taskId: number, tool: string, argv?: string[]): ParkedCall {
  if (!isTaskId(taskId)) throw new Error("not a task id");
  return {
    task: taskId,
    taskId,
    callId: `c${taskId}`,
    tool,
    reason: "outside",
    detail: "",
    ...(argv === undefined ? {} : { argv }),
  };
}

/** Root r with children a and b, and an unrelated tree s. */
const THREADS = [
  { id: "r", doc: { rootId: "r" } },
  { id: "a", doc: { rootId: "r" } },
  { id: "b", doc: { rootId: "r" } },
  { id: "s", doc: { rootId: "s" } },
];

function app(
  waiting: Record<string, ParkedCall[]>,
  saveResult: SaveRunCommandResult = { kind: "saved" },
  pi?: PiApprovals,
) {
  const signalled: number[] = [];
  const saved: { threadId: string; argv: readonly string[] }[] = [];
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
    saveRunCommand: async (threadId, argv) => {
      if (saveResult.kind === "saved") saved.push({ threadId, argv });
      return saveResult;
    },
    ...(pi === undefined ? {} : { pi: () => pi }),
    invalid: badRequest,
    context: BACKGROUND_CONTEXT,
  });
  const post = (id: string, body: object) =>
    api.request(`/threads/${id}/approvals`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestId: "req-1", ...body }),
    });
  return { signalled, grants, saved, post };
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

describe("POST /threads/:id/approvals on a pi node", () => {
  const piNode = (open: number[]) => {
    const decided: Parameters<PiApprovals["decide"]>[0][] = [];
    const pi: PiApprovals = {
      owns: (id) => id.startsWith("pt_"),
      decide: async (input) => {
        decided.push(input);
        return open.includes(input.cardId) ? "answered" : "not_waiting";
      },
    };
    return { decided, t: app({ a: [parked(1, "edit")] }, { kind: "saved" }, pi) };
  };

  it("answers the node's card, and leaves Durable threads to the harness", async () => {
    const { decided, t } = piNode([7]);
    const response = await t.post("pt_9", { taskId: 7, approve: true, grant: "15m" });
    expect(response.status).toBe(202);
    expect(decided).toEqual([{ nodeId: "pt_9", cardId: 7, approve: true, grant: "15m" }]);

    expect((await t.post("pt_9", { taskId: 8, approve: false })).status).toBe(409);
    expect((await t.post("a", { taskId: 1, approve: true })).status).toBe(202);
    expect(t.signalled).toEqual([1]);
  });

  it("refuses to save a command for a pi node", async () => {
    const { decided, t } = piNode([7]);
    expect((await t.post("pt_9", { taskId: 7, approve: true, allowAlways: true })).status).toBe(
      400,
    );
    expect(decided).toEqual([]);
  });
});

describe("POST /threads/:id/approvals with allowAlways", () => {
  const TEST_UNIT = ["pnpm", "--filter", "frontend", "test:unit"];

  it("saves the argv, approves the call and the tree's waiting calls it covers", async () => {
    const t = app({
      a: [parked(1, "run", TEST_UNIT)],
      b: [
        parked(2, "run", [...TEST_UNIT, "src/a.test.ts"]),
        parked(3, "run", [...TEST_UNIT, "--watch"]),
        parked(4, "run", ["pnpm", "--filter", "frontend", "lint"]),
      ],
      s: [parked(5, "run", TEST_UNIT)],
    });
    const response = await t.post("a", { taskId: 1, approve: true, allowAlways: true });
    expect(response.status).toBe(202);
    expect(t.saved).toEqual([{ threadId: "a", argv: TEST_UNIT }]);
    // A file argument is covered; an option, another script, and another tree still wait.
    expect(t.signalled.toSorted()).toEqual([1, 2]);
  });

  it("refuses a call with no argv, and leaves it waiting", async () => {
    const t = app({ a: [parked(1, "edit"), parked(2, "run")] });
    expect((await t.post("a", { taskId: 1, approve: true, allowAlways: true })).status).toBe(400);
    expect((await t.post("a", { taskId: 2, approve: true, allowAlways: true })).status).toBe(400);
    expect(t.saved).toEqual([]);
    expect(t.signalled).toEqual([]);
  });

  it("leaves the call waiting when the save is refused", async () => {
    const t = app({ a: [parked(1, "run", TEST_UNIT)] }, { kind: "refused", message: "full" });
    const response = await t.post("a", { taskId: 1, approve: true, allowAlways: true });
    expect(response.status).toBe(400);
    expect(t.signalled).toEqual([]);
  });

  it("rejects a denial that saves a command", async () => {
    const t = app({ a: [parked(1, "run", TEST_UNIT)] });
    expect((await t.post("a", { taskId: 1, approve: false, allowAlways: true })).status).toBe(400);
    expect(t.signalled).toEqual([]);
  });
});
