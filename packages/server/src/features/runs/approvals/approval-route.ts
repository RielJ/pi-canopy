/**
 * `POST /threads/:id/approvals`: the user's answer to a tool call that waits for approval. It
 * delivers `canopy.approval` to the parked tool task; the task wakes, its gate reads the answer,
 * and the call runs or is blocked in the same run. No message is sent.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { zValidator } from "@hono/zod-validator";
import { apiRoutes, type AckResponse } from "@pi-canopy/shared/api/endpoints";
import { approvalKey } from "@pi-canopy/shared/threads/approval";
import type { Hono } from "hono";
import type { z } from "zod";
import { apiErrorResponse } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { ApprovalSignal } from "./approval-gate";
import type { ApprovalTracker } from "./approval-tracker";

const NOT_WAITING = {
  status: 409,
  code: "conflict",
  message: "That call no longer waits for approval",
} as const;

export function registerApprovalRoute(input: {
  readonly api: Hono<ApiEnv>;
  readonly harness: Pick<Harness, "signal">;
  readonly projection: ThreadProjection;
  readonly approvals: Pick<ApprovalTracker, "approvals">;
  /** 400 for a request that fails its schema. */
  readonly invalid: (error: z.core.$ZodError) => Response;
  readonly context: Context;
}): void {
  const { api, harness, projection, approvals, invalid, context } = input;
  const route = apiRoutes.decideApproval;
  api.post(
    route.path,
    zValidator("param", route.params, (result) =>
      result.success ? undefined : invalid(result.error),
    ),
    zValidator("json", route.body, (result) =>
      result.success ? undefined : invalid(result.error),
    ),
    async (c) => {
      const { id } = c.req.valid("param");
      const { taskId, approve } = c.req.valid("json");
      const thread = projection.thread(id);
      if (thread === undefined || thread.doc.deletedAt !== undefined) {
        return apiErrorResponse({ status: 404, code: "not_found", message: "No such thread" });
      }
      // Only a call this thread's view lists: the id alone could name any task of the Session.
      const pending = approvals.approvals(id).find((each) => each.taskId === taskId);
      if (pending === undefined) return apiErrorResponse(NOT_WAITING);
      const result = await harness.signal(
        pending.task,
        ApprovalSignal,
        approvalKey(pending),
        { approved: approve },
        context,
      );
      // `duplicate`: answered already (a double click), which is what the user wanted.
      if (result !== "delivered" && result !== "duplicate") return apiErrorResponse(NOT_WAITING);
      return c.json({ ok: true } satisfies AckResponse, 202);
    },
  );
}
