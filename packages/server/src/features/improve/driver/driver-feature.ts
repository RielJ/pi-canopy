/**
 * The driver routes (FR-I11, FR-I13): `POST /threads/:id/feature-complete` confirms a driver's
 * Feature complete card, and `DELETE /threads/:id` of a driver is refused while its feature root
 * has live work, as `DELETE /projects/:id` is (FR-P6).
 *
 * List this feature before `threads`: its delete middleware must run before the threads feature's
 * delete route. It reads the projection per request, which exists by then.
 *
 * With `waveCap`, `wakeFeature` runs the driver auto-wake (FR-I8, FR-I10; `driver-wake.ts`): built
 * and started in its `routes`, stopped on close. Its send hook is a middleware on
 * `POST /threads/:id/messages`, listed before the runs feature's route: an accepted user message
 * to a driver resets `waves` and turns `autoWake` back on.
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
import { createDriverWake, type DriverWake, type WaveCap } from "./driver-wake";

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
  const driver = projection.thread(threadId);
  const featureRootId = driver?.doc.featureRootId;
  const root = featureRootId === undefined ? undefined : projection.thread(featureRootId);
  if (driver === undefined || root === undefined || !isLive(root)) return [];
  const projectId = projectIdOf(projection, root);
  if (projectId === undefined) return [];
  // The driver's own turn, running, queued or about to wake, counts as the feature's live work.
  return liveThreads({ projection, projectId, isDriverAwake }).filter(
    (ref) => ref.id === threadId || ref.rootId === featureRootId,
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

export type DriverFeature = ServerFeature & {
  /** The auto-wake, once `routes` built it; undefined without `waveCap` (tests). */
  readonly wake: () => DriverWake | undefined;
  /**
   * Runs the auto-wake and its send hook. List it after `threads`, whose `routes` builds the
   * projection, and before `runs`, whose send route the hook wraps.
   */
  readonly wakeFeature: ServerFeature;
};

export function createDriverFeature({
  threads,
  startCompletion,
  isDriverAwake: suppliedAwake,
  waveCap,
}: {
  threads: Pick<ThreadsFeature, "projection">;
  /**
   * Starts the completion turn. Default: the request is passed on to `POST /threads/:id/complete`
   * with the caller's headers, so it passes the same session check.
   */
  startCompletion?: StartCompletion;
  /** Read per request. Default: the auto-wake's, or no driver awake without one. */
  isDriverAwake?: () => IsDriverAwake;
  /** A project's `driverWaveCap` (FR-I10). Given: the feature runs the auto-wake (FR-I8). */
  waveCap?: WaveCap;
}): DriverFeature {
  const context = BACKGROUND_CONTEXT;
  let wake: DriverWake | undefined;
  const isDriverAwake = (): IsDriverAwake =>
    suppliedAwake?.() ?? wake?.isDriverAwake ?? NO_DRIVER_AWAKE;
  return {
    name: "improve-driver",
    wake: () => wake,
    wakeFeature: {
      name: "improve-driver-wake",
      routes({ api, harness, log }) {
        if (waveCap === undefined) return;
        const built = createDriverWake({
          harness,
          projection: threads.projection(),
          waveCap,
          context,
          log,
        });
        wake = built;
        built.start().catch((err: unknown) => log.error({ err }, "driver wake did not start"));
        // FR-I10 send hook: runs around the runs feature's send route, listed after this one.
        api.on("POST", apiRoutes.sendMessage.path, async (c, next) => {
          await next();
          const threadId = c.req.param("id");
          if (threadId !== undefined && c.res.ok) await built.userMessaged(threadId);
          return undefined;
        });
      },
      close() {
        wake?.stop();
      },
    },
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
