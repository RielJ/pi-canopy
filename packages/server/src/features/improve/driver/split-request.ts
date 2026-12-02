/**
 * `split_request`: a driver whose request holds separate features splits it, one driver per
 * feature. The first part stays with the calling driver; each other part becomes a new driver in
 * the project's Grow root, started through the same `ImproveStarter` as the composer's Send, so it
 * takes or files its own task, plans with the user, and launches its own tree.
 *
 * Every call waits for the user's approval (`approvalGate`): the card lists the parts, and a
 * denial keeps the request as one. Each new driver's Start request id comes from the calling
 * thread, the call id and the part's place, so a rerun of the call creates nothing new.
 */
import { createHash } from "node:crypto";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineTool, hook, ToolTask, type ToolRegistration } from "@earendil-works/pi-durable";
import { RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import {
  SPLIT_REQUEST_TOOL_NAME,
  type SplitPart,
  SplitRequestArgsSchema,
  type SplitRequestResult,
} from "@pi-canopy/shared/threads/agent-tools";
import { APPROVAL_DETAIL_MAX, type ApprovalRequest } from "@pi-canopy/shared/threads/approval";
import { z } from "zod";
import { approvalGate } from "@/features/runs/approvals/approval-gate";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { type ImproveStarter, isDriver } from "../start";

type SplitProjection = Pick<ThreadProjection, "ready" | "thread">;

export type SplitRequestOptions = {
  readonly projection: () => SplitProjection;
  /** The Improve feature's starter, built in its `routes`. Undefined before then. */
  readonly start: () => ImproveStarter | undefined;
};

export const SPLIT_NOT_A_DRIVER = "Only a feature driver can split its request.";
export const SPLIT_UNAVAILABLE = "Splitting a request is not available on this server.";

/** The reason on the approval card. */
export function splitReason(count: number): string {
  return `splits this request into ${count} features, each with its own driver and tree`;
}

/** The card's list: one line per part, the first one marked as staying here. */
export function splitDetail(parts: readonly SplitPart[]): string {
  return parts
    .map((part, index) =>
      index === 0 ? `${part.title} (stays here)` : `${part.title} → new driver`,
    )
    .join("\n")
    .slice(0, APPROVAL_DETAIL_MAX);
}

/** The Start request id of part `index` (1 or more) of the call `callId` on `threadId`. */
export function splitStartRequestId(threadId: string, callId: string, index: number) {
  const digest = createHash("sha256").update(`${threadId}\n${callId}`).digest("hex").slice(0, 32);
  return RequestIdSchema.parse(`split:${digest}:${index}`);
}

/** A new driver's first message: the part's title line, its brief, and where it came from. */
export function splitStartText(part: SplitPart, fromThreadId: string): string {
  return `${part.title}\n\n${part.brief}\n\n(Split from thread:${fromThreadId}.)`;
}

function parameters(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(schema, { io: "input" });
  return rest;
}

const failed = (text: string) => ({ output: [{ type: "text" as const, text }], isError: true });

/** The approval a call needs: every valid `split_request` from a driver; else undefined. */
export function splitApproval(
  projection: Pick<ThreadProjection, "thread">,
  call: { readonly id: string; readonly name: string; readonly arguments: unknown },
  threadId: string,
): ApprovalRequest | undefined {
  if (call.name !== SPLIT_REQUEST_TOOL_NAME) return undefined;
  const args = SplitRequestArgsSchema.safeParse(call.arguments);
  // An invalid call or a non-driver fails in `execute`, with nothing to approve.
  if (!args.success || !isDriver(projection, threadId)) return undefined;
  return {
    callId: call.id,
    tool: call.name,
    reason: splitReason(args.data.parts.length),
    detail: splitDetail(args.data.parts),
  };
}

/** Parks every driver's `split_request` until the user approves or denies it. */
export function createSplitGate({ projection }: Pick<SplitRequestOptions, "projection">) {
  return hook(ToolTask, {
    beforeTool: async (call, api) => {
      if (call.name !== SPLIT_REQUEST_TOOL_NAME) return undefined;
      const built = projection();
      await built.ready();
      const request = splitApproval(built, call, String(api.conversationId));
      return request === undefined ? undefined : approvalGate(api, request, BACKGROUND_CONTEXT);
    },
  });
}

export function createSplitRequestTool({
  projection,
  start,
}: SplitRequestOptions): ToolRegistration {
  return defineTool({
    name: SPLIT_REQUEST_TOOL_NAME,
    description:
      "Drivers only: split a request that holds separate features, each of which would ship and " +
      "be reviewed on its own, into one driver per feature. The first part stays with you; each " +
      "other part gets a new driver that plans and launches its own tree. The user approves the " +
      "split first. Do not split the steps of one feature: those are nodes in one plan.",
    parameters: parameters(SplitRequestArgsSchema),
    // Each part's Start request id is fixed per call, so a rerun finds the drivers it made.
    replay: "safe",
    execute: async (rawArgs, api) => {
      const args = SplitRequestArgsSchema.safeParse(rawArgs);
      if (!args.success) return failed(z.prettifyError(args.error));
      const threadId = String(api.conversationId);
      const built = projection();
      await built.ready();
      const caller = built.thread(threadId);
      if (caller === undefined || !isDriver(built, threadId)) return failed(SPLIT_NOT_A_DRIVER);
      const projectId = built.thread(caller.doc.rootId)?.doc.projectId;
      const starter = start();
      if (projectId === undefined || starter === undefined) return failed(SPLIT_UNAVAILABLE);
      const [kept, ...others] = args.data.parts;
      const drivers: SplitRequestResult["drivers"][number][] = [];
      for (const [offset, part] of others.entries()) {
        const started = await starter({
          projectId,
          requestId: splitStartRequestId(threadId, api.callId, offset + 1),
          text: splitStartText(part, threadId),
          // The new driver talks on the model the user picked for this one.
          ...(caller.model === undefined
            ? {}
            : {
                settings: { model: { provider: caller.model.provider, id: caller.model.modelId } },
              }),
        });
        if (started.kind !== "started") {
          const made = drivers.map((d) => `thread:${d.threadId} (${d.title})`).join(", ");
          return failed(
            `"${part.title}" did not start: ${started.message}` +
              (made === "" ? "" : ` Started before it: ${made}.`),
          );
        }
        drivers.push({ title: part.title, threadId: started.threadId });
      }
      const details: SplitRequestResult = { drivers };
      const list = drivers.map((d) => `- ${d.title}: thread:${d.threadId}`).join("\n");
      const text =
        `Split done. New drivers, each planning its own tree with the user:\n${list}\n` +
        `Keep driving "${kept?.title ?? ""}" here; leave the other parts to their drivers.`;
      return { output: [{ type: "text", text }], details };
    },
  });
}
