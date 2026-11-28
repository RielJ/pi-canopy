/**
 * Tool calls that wait for the user's approval (soft blocks). A guard that would refuse a call
 * outright for a risky but legitimate action (a `git remote add`, a write outside the worktree, a
 * `run` command that is not on the allowlist) parks the call instead, and the thread shows Needs
 * you until the user approves or denies it.
 *
 * The server parks the call's tool task on the `canopy.approval` signal under a key that is this
 * request as JSON, so the request needs no storage of its own: the task graph lists every sleeping
 * task with its keys.
 */
import { z } from "zod";

/** The signal a parked call sleeps on. */
export const APPROVAL_SIGNAL = "canopy.approval";

/** The most characters of a command or path an approval request carries. */
export const APPROVAL_DETAIL_MAX = 2_000;

/** What the user approves: the call, and why it needs approval. */
export const ApprovalRequestSchema = z.object({
  callId: z.string(),
  tool: z.string(),
  /** Why the guard asks, for the user. */
  reason: z.string(),
  /** The command or path the call acts on, cut to `APPROVAL_DETAIL_MAX` characters. */
  detail: z.string(),
});
export type ApprovalRequest = z.infer<typeof ApprovalRequestSchema>;

/** A parked call as thread views carry it: the request and the tool task to signal. */
export const PendingApprovalSchema = ApprovalRequestSchema.extend({
  taskId: z.number().int().positive(),
});
export type PendingApproval = z.infer<typeof PendingApprovalSchema>;

/** The signal key of a request. Stable for the same request, so a rerun of the gate finds it. */
export function approvalKey(request: ApprovalRequest): string {
  const detail = request.detail.slice(0, APPROVAL_DETAIL_MAX);
  return JSON.stringify({
    callId: request.callId,
    tool: request.tool,
    reason: request.reason,
    detail,
  });
}

/** The request a signal key holds; undefined for a key that is not one. */
export function parseApprovalKey(key: string): ApprovalRequest | undefined {
  try {
    const parsed = ApprovalRequestSchema.safeParse(JSON.parse(key));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}
