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
  /**
   * A `run` call's argv, so the user can save it to the project's allowlist. Absent for other
   * tools, and for an argv too long to save.
   */
  argv: z.array(z.string()).optional(),
});
export type ApprovalRequest = z.infer<typeof ApprovalRequestSchema>;

/**
 * How long an approval also covers the tree's later calls of the same tool, without asking:
 * `15m` for fifteen minutes, `untilDone` until the tree's root is completed, dropped, archived or
 * deleted. Grants live in memory, so a server restart ends both.
 */
export const ApprovalGrantSchema = z.enum(["15m", "untilDone"]);
export type ApprovalGrant = z.infer<typeof ApprovalGrantSchema>;

/**
 * Tools whose approvals a grant may cover. `merge_feature`, `cleanup_feature` and `remove_node`
 * are one-off steps, so each one asks.
 */
const GRANTABLE_TOOLS: ReadonlySet<string> = new Set(["write", "edit", "bash", "run"]);

export function isGrantableTool(tool: string): boolean {
  return GRANTABLE_TOOLS.has(tool);
}

/** A parked call as thread views carry it: the request and the tool task to signal. */
export const PendingApprovalSchema = ApprovalRequestSchema.extend({
  taskId: z.number().int().positive(),
});
export type PendingApproval = z.infer<typeof PendingApprovalSchema>;

/** The text the model gets for a denied call, on either engine. */
export function deniedText(reason: string): string {
  return `The user denied this call (${reason}). Do not retry it: continue another way, or ask_user if you are stuck.`;
}

/** The signal key of a request. Stable for the same request, so a rerun of the gate finds it. */
export function approvalKey(request: ApprovalRequest): string {
  const detail = request.detail.slice(0, APPROVAL_DETAIL_MAX);
  return JSON.stringify({
    callId: request.callId,
    tool: request.tool,
    reason: request.reason,
    detail,
    // Left out when absent, so a request without it keeps the key it had before `argv` existed.
    ...(request.argv === undefined ? {} : { argv: request.argv }),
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
