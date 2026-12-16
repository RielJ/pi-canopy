/**
 * `POST /threads/:id/approvals`: the user's answer to a tool call that waits for approval. It
 * delivers `canopy.approval` to the parked tool task; the task wakes, its gate reads the answer,
 * and the call runs or is blocked in the same run. No message is sent.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { zValidator } from "@hono/zod-validator";
import { apiRoutes, type AckResponse } from "@pi-canopy/shared/api/endpoints";
import { type RunCommand, RunCommandSchema } from "@pi-canopy/shared/projects/settings";
import {
  type ApprovalGrant,
  approvalKey,
  isGrantableTool,
  type PendingApproval,
} from "@pi-canopy/shared/threads/approval";
import type { Hono } from "hono";
import type { z } from "zod";
import { apiErrorResponse } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import type { ProjectedThread } from "@/features/threads/views/projection";
import { ApprovalSignal } from "./approval-gate";
import type { ApprovalGrants } from "./approval-grants";
import type { ApprovalTracker, ParkedCall } from "./approval-tracker";
import { checkRunArgv, withSavedCommands } from "../tools/argv-policy";

/** What saving a `run` command for a thread's project did. */
export type SaveRunCommandResult =
  | { readonly kind: "saved" }
  | { readonly kind: "refused"; readonly message: string };

/** The argv "Always allow" saves for `pending`: a `run` call that carries one; else undefined. */
function savableArgv(pending: PendingApproval): RunCommand | undefined {
  if (pending.tool !== "run") return undefined;
  const parsed = RunCommandSchema.safeParse(pending.argv);
  return parsed.success ? parsed.data : undefined;
}

/** Whether `saved` alone lets `call` run. */
function savedCovers(saved: RunCommand, call: PendingApproval): boolean {
  if (call.tool !== "run" || call.argv === undefined) return false;
  return checkRunArgv(call.argv, withSavedCommands({ commands: [] }, [saved])).ok;
}

const NOT_WAITING = {
  status: 409,
  code: "conflict",
  message: "That call no longer waits for approval",
} as const;

/**
 * Approvals of pi-engine nodes (option1-rewrite.md slice 33). They are cards, and `taskId` is the
 * card id, so the web answers both engines through this route.
 */
export interface PiApprovals {
  /** Whether `threadId` is a pi node; the route answers its approvals here. */
  owns(threadId: string): boolean;
  decide(input: {
    readonly nodeId: string;
    readonly cardId: number;
    readonly approve: boolean;
    readonly grant: ApprovalGrant | undefined;
  }): Promise<"answered" | "not_waiting">;
}

/** What the route reads of a thread: `ThreadProjection` satisfies it. */
type RouteThread = Pick<ProjectedThread, "id"> & {
  readonly doc: Pick<ProjectedThread["doc"], "rootId" | "deletedAt">;
};
type RouteProjection = {
  thread(id: string): RouteThread | undefined;
  threads(): readonly RouteThread[];
};

export function registerApprovalRoute(input: {
  readonly api: Hono<ApiEnv>;
  readonly harness: Pick<Harness, "signal">;
  readonly projection: RouteProjection;
  readonly approvals: Pick<ApprovalTracker, "approvals">;
  /** Where an approval's `grant` is recorded, so the tree's later calls of the tool pass. */
  readonly grants: Pick<ApprovalGrants, "grant">;
  /** Saves a `run` argv for the thread's project (`allowAlways`). Absent: `allowAlways` is a 400. */
  readonly saveRunCommand?: (threadId: string, argv: RunCommand) => Promise<SaveRunCommandResult>;
  /** Read per request: the pi engine's approvals. */
  readonly pi?: () => PiApprovals | undefined;
  /** 400 for a request that fails its schema. */
  readonly invalid: (error: z.core.$ZodError) => Response;
  readonly context: Context;
}): void {
  const { api, harness, projection, approvals, grants, invalid, context } = input;
  /** Approve every waiting call of the tree of `rootId`, other than `taskId`, that `covered` takes. */
  const approveWaiting = async (
    rootId: string,
    taskId: number,
    covered: (call: ParkedCall) => boolean,
  ): Promise<void> => {
    const waiting = projection
      .threads()
      .filter((each) => each.doc.rootId === rootId && each.doc.deletedAt === undefined)
      .flatMap((each) => approvals.approvals(each.id))
      .filter((each) => each.taskId !== taskId && covered(each));
    // A call that stopped waiting meanwhile answers `not_found` or similar: nothing to do.
    await Promise.all(
      waiting.map((each) =>
        harness.signal(each.task, ApprovalSignal, approvalKey(each), { approved: true }, context),
      ),
    );
  };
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
      const { taskId, approve, grant, allowAlways } = c.req.valid("json");
      const pi = input.pi?.();
      if (pi?.owns(id) === true) {
        // Pi nodes have no `run` tool, so there is no argv to save.
        if (allowAlways === true) {
          return apiErrorResponse({
            status: 400,
            code: "bad_request",
            message: "Only a run command can be saved to the allowlist",
          });
        }
        const decided = await pi.decide({ nodeId: id, cardId: taskId, approve, grant });
        if (decided === "not_waiting") return apiErrorResponse(NOT_WAITING);
        return c.json({ ok: true } satisfies AckResponse, 202);
      }
      const thread = projection.thread(id);
      if (thread === undefined || thread.doc.deletedAt !== undefined) {
        return apiErrorResponse({ status: 404, code: "not_found", message: "No such thread" });
      }
      // Only a call this thread's view lists: the id alone could name any task of the Session.
      const pending = approvals.approvals(id).find((each) => each.taskId === taskId);
      if (pending === undefined) return apiErrorResponse(NOT_WAITING);
      // Saved before the answer, so a save that fails leaves the call waiting for another answer.
      const saved = allowAlways === true ? savableArgv(pending) : undefined;
      if (allowAlways === true) {
        if (saved === undefined || input.saveRunCommand === undefined) {
          return apiErrorResponse({
            status: 400,
            code: "bad_request",
            message: "Only a run command can be saved to the allowlist",
          });
        }
        const save = await input.saveRunCommand(id, saved);
        if (save.kind === "refused") {
          return apiErrorResponse({ status: 400, code: "bad_request", message: save.message });
        }
      }
      const result = await harness.signal(
        pending.task,
        ApprovalSignal,
        approvalKey(pending),
        { approved: approve },
        context,
      );
      // `duplicate`: answered already (a double click), which is what the user wanted.
      if (result !== "delivered" && result !== "duplicate") return apiErrorResponse(NOT_WAITING);
      const rootId = thread.doc.rootId;
      // Recorded after the answer lands, so a 409 grants nothing. Calls made from here on pass
      // at their gate; calls of the same tree and tool that wait now are answered here.
      if (approve && grant !== undefined && isGrantableTool(pending.tool)) {
        grants.grant({ threadId: id, tool: pending.tool, grant });
        await approveWaiting(rootId, taskId, (each) => each.tool === pending.tool);
      }
      // Later calls read the saved command at their gate; the tree's waiting ones it covers pass now.
      if (saved !== undefined)
        await approveWaiting(rootId, taskId, (each) => savedCovers(saved, each));
      return c.json({ ok: true } satisfies AckResponse, 202);
    },
  );
}
