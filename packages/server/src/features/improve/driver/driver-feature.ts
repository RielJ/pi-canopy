/**
 * The driver routes (FR-I11, FR-I13): `POST /threads/:id/feature-complete` confirms a driver's
 * Feature complete card, and `DELETE /threads/:id` of a driver is refused while its feature root
 * has live work, as `DELETE /projects/:id` is (FR-P6).
 *
 * Its delete middleware must run before the threads feature's delete route, so the composer lists
 * `threads` as requiring it. It reads the projection per request, which exists by then.
 *
 * With `waveCap`, `wakeFeature` runs the driver auto-wake (FR-I8, FR-I10; `driver-wake.ts`): built
 * and started in its `routes`, stopped on close. Its send hook is a middleware on
 * `POST /threads/:id/messages` that must wrap the runs feature's route (the composer lists `runs`
 * as requiring it): an accepted user message to a driver resets `waves` and turns `autoWake` back
 * on.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { zValidator } from "@hono/zod-validator";
import { type AckResponse, type ApiError, apiRoutes } from "@pi-canopy/shared/api/endpoints";
import type { LiveThreadRef } from "@pi-canopy/shared/projects/project";
import type { z } from "zod";

import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import { type IsDriverAwake, liveThreads, NO_DRIVER_AWAKE } from "@/features/projects/live-work";
import type { ThreadsFeature } from "@/features/threads/feature";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { isLive, projectIdOf } from "@/features/threads/views/views";
import { driverTreesOf } from "@/features/feature-roots/driver-trees";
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
  // Multi-tree Grow §3.6: every tree the driver launched counts, not only the first. The
  // first tree also counts through `featureRootId`, which names it even without `featureOf`.
  const roots = driverTreesOf(projection, threadId);
  const named = projection.thread(projection.thread(threadId)?.doc.featureRootId ?? "");
  if (named !== undefined && isLive(named) && !roots.some((root) => root.id === named.id)) {
    roots.unshift(named);
  }
  const first = roots[0];
  if (projection.thread(threadId) === undefined || first === undefined) return [];
  const projectId = projectIdOf(projection, first);
  if (projectId === undefined) return [];
  const rootIds = new Set(roots.map((root) => root.id));
  // The driver's own turn, running, queued or about to wake, counts as the feature's live work.
  return liveThreads({ projection, projectId, isDriverAwake }).filter(
    (ref) => ref.id === threadId || rootIds.has(ref.rootId),
  );
}

function invalid(result: { success: boolean; error?: z.core.$ZodError }): Response | undefined {
  return result.success || result.error === undefined ? undefined : badRequest(result.error);
}

/** The completion turn, in process: the threads feature's `complete` with no summary. */
export function completeInProcess(threads: Pick<ThreadsFeature, "complete">): StartCompletion {
  return ({ threadId, requestId }) => threads.complete({ threadId, requestId, summary: undefined });
}

export type DriverFeature = ServerFeature & {
  /** The auto-wake, once `routes` built it; undefined without `waveCap` (tests). */
  readonly wake: () => DriverWake | undefined;
  /** Runs the auto-wake and its send hook. Requires `threads`, whose `routes` builds the projection. */
  readonly wakeFeature: ServerFeature;
};

export function createDriverFeature({
  threads,
  startCompletion,
  isDriverAwake: suppliedAwake,
  waveCap,
}: {
  threads: Pick<ThreadsFeature, "projection" | "complete">;
  /** Starts the completion turn. Default: {@link completeInProcess} on `threads`. */
  startCompletion?: StartCompletion;
  /** Read per request. Default: the auto-wake's, or no driver awake without one. */
  isDriverAwake?: () => IsDriverAwake;
  /** A project's `driverWaveCap` (FR-I10). Given: the feature runs the auto-wake (FR-I8). */
  waveCap?: WaveCap;
}): DriverFeature {
  const context = BACKGROUND_CONTEXT;
  let wake: DriverWake | undefined;
  const complete = startCompletion ?? completeInProcess(threads);
  const isDriverAwake = (): IsDriverAwake =>
    suppliedAwake?.() ?? wake?.isDriverAwake ?? NO_DRIVER_AWAKE;
  return {
    name: "improve-driver",
    wake: () => wake,
    wakeFeature: {
      name: "improve-driver-wake",
      requires: ["threads"],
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
