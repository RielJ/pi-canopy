/**
 * The driver routes (FR-I11, FR-I13): `POST /threads/:id/feature-complete` confirms a driver's
 * Feature complete card, and `DELETE /threads/:id` of a driver is refused while its feature root
 * has live work, as `DELETE /projects/:id` is (FR-P6).
 *
 * List this feature before `threads`: its delete middleware must run before the threads feature's
 * delete route. It reads the projection per request, which exists by then.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { zValidator } from "@hono/zod-validator";
import {
  type AckResponse,
  type ApiError,
  ApiErrorSchema,
  apiRoutes,
} from "@pi-canopy/shared/api/endpoints";
import type { LiveThreadRef } from "@pi-canopy/shared/projects/project";
import type { Hono } from "hono";
import type { z } from "zod";

import { apiErrorResponse } from "@/app/errors";
import type { ApiEnv, ServerFeature } from "@/app/feature";
import { type IsDriverAwake, liveThreads, NO_DRIVER_AWAKE } from "@/features/projects/live-work";
import type { ThreadsFeature } from "@/features/threads/feature";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { isLive, projectIdOf } from "@/features/threads/views/views";
import { isDriver } from "../start";
import { pendingCompletion } from "./driver-tools";

/**
 * Start a thread's completion turn (`LifecycleService.complete` with no summary): the
 * `write_summary` turn of `POST /threads/:id/complete`, which ends with the thread Done.
 */
export type StartCompletion = (input: {
  threadId: string;
  requestId: string;
}) => Promise<
  | { readonly kind: "changed" | "unchanged" }
  | { readonly kind: "conflict" | "not_found"; readonly message: string }
>;

export const NO_PENDING_COMPLETE = "No Feature complete card is pending for this driver.";

/** FR-I13: the live threads of the driver's feature root, or [] when nothing blocks the delete. */
export function driverDeleteBlockers({
  projection,
  threadId,
  isDriverAwake,
}: {
  projection: ThreadProjection;
  threadId: string;
  isDriverAwake: IsDriverAwake;
}): LiveThreadRef[] {
  if (!isDriver(projection, threadId)) return [];
  const featureRootId = projection.thread(threadId)?.doc.featureRootId;
  const root = featureRootId === undefined ? undefined : projection.thread(featureRootId);
  if (root === undefined || !isLive(root)) return [];
  const projectId = projectIdOf(projection, root);
  if (projectId === undefined) return [];
  return liveThreads({ projection, projectId, isDriverAwake }).filter(
    (ref) => ref.rootId === featureRootId,
  );
}

function invalid(result: { success: boolean; error?: z.core.$ZodError }): Response | undefined {
  if (result.success || result.error === undefined) return undefined;
  const issue = result.error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : `${issue.path.join(".")}: `;
  return apiErrorResponse({
    status: 400,
    code: "bad_request",
    message: `${where}${issue?.message ?? "invalid request"}`,
  });
}

/** The completion turn, through the threads feature's own `POST /threads/:id/complete`. */
function completeRoute(api: Hono<ApiEnv>, request: Request): StartCompletion {
  return async ({ threadId, requestId }) => {
    const headers = new Headers(request.headers);
    headers.set("content-type", "application/json");
    const res = await api.request(apiRoutes.complete.path.replace(":id", threadId), {
      method: apiRoutes.complete.method,
      headers,
      body: JSON.stringify({ requestId }),
    });
    if (res.ok) return { kind: "changed" };
    const body = ApiErrorSchema.safeParse(await res.json().catch(() => undefined));
    const message = body.success ? body.data.error.message : `complete failed: ${res.status}`;
    return res.status === 404 ? { kind: "not_found", message } : { kind: "conflict", message };
  };
}

export function createDriverFeature({
  threads,
  startCompletion,
  isDriverAwake = () => NO_DRIVER_AWAKE,
}: {
  threads: Pick<ThreadsFeature, "projection">;
  /**
   * Starts the completion turn. Default: the request is passed on to `POST /threads/:id/complete`
   * with the caller's headers, so it passes the same session check.
   */
  startCompletion?: StartCompletion;
  /** Read per request; wave 2's auto-wake supplies it. */
  isDriverAwake?: () => IsDriverAwake;
}): ServerFeature {
  const context = BACKGROUND_CONTEXT;
  return {
    name: "improve-driver",
    routes({ api, harness }) {
      api.on("DELETE", apiRoutes.deleteThread.path, async (c, next) => {
        const threadId = c.req.param("id");
        if (threadId !== undefined) {
          const projection = threads.projection();
          await projection.ready();
          const live = driverDeleteBlockers({
            projection,
            threadId,
            isDriverAwake: isDriverAwake(),
          });
          if (live.length > 0) {
            return Response.json(
              {
                error: {
                  code: "project_busy",
                  message: "The feature has live work. Stop it before you delete its driver.",
                  liveThreads: live,
                },
              } satisfies ApiError,
              { status: 409 },
            );
          }
        }
        await next();
        return undefined;
      });

      api.post(
        apiRoutes.confirmFeatureComplete.path,
        zValidator("param", apiRoutes.confirmFeatureComplete.params, invalid),
        zValidator("json", apiRoutes.confirmFeatureComplete.body, invalid),
        async (c) => {
          const { id } = c.req.valid("param");
          const { requestId } = c.req.valid("json");
          const projection = threads.projection();
          await projection.ready();
          const thread = projection.thread(id);
          if (thread === undefined || !isLive(thread)) {
            return apiErrorResponse({ status: 404, code: "not_found", message: "No such thread" });
          }
          if (!isDriver(projection, id)) {
            return apiErrorResponse({
              status: 409,
              code: "conflict",
              message: "Only a feature driver has a Feature complete card.",
            });
          }
          // A retried confirm after the driver went Done.
          if (thread.doc.lifecycle === "completed")
            return c.json({ ok: true } satisfies AckResponse);
          const pending = await harness.commit(
            (tx) => pendingCompletion(tx, thread.conversationId),
            context,
          );
          if (pending === undefined) {
            return apiErrorResponse({
              status: 409,
              code: "conflict",
              message: NO_PENDING_COMPLETE,
            });
          }
          const complete = startCompletion ?? completeRoute(api, c.req.raw);
          const outcome = await complete({ threadId: id, requestId });
          switch (outcome.kind) {
            case "changed":
            case "unchanged":
              return c.json({ ok: true } satisfies AckResponse);
            case "not_found":
              return apiErrorResponse({ status: 404, code: "not_found", message: outcome.message });
            case "conflict":
              return apiErrorResponse({ status: 409, code: "conflict", message: outcome.message });
            default: {
              const exhaustive: never = outcome;
              return exhaustive;
            }
          }
        },
      );
    },
  };
}
