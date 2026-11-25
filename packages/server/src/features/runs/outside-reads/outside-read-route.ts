/**
 * `POST /threads/:id/outside-reads`: the user's answer to an outside-read request card. Allow adds
 * the folder to the thread's `outsideReadGrants` (idempotent per folder) and then sends
 * `Allowed reading <dir>.`; Deny only sends `Denied reading <dir>.`. The message goes through the
 * normal send path in the thread's mode, so its `requestId` makes a replay a no-op and the run
 * continues with the next request.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { zValidator } from "@hono/zod-validator";
import { apiRoutes, type AckResponse } from "@pi-canopy/shared/api/endpoints";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import type { Hono } from "hono";
import type { z } from "zod";
import { apiErrorResponse } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import { ThreadDocs } from "@/features/threads/thread-docs";
import type { ThreadProjection } from "@/features/threads/views/projection";
import type { SendInput, SendResult } from "../messages";
import { decisionText, realDir, withGrant } from "./grants";

export type OutsideReadRouteInput = {
  readonly api: Hono<ApiEnv>;
  readonly harness: Harness;
  readonly projection: ThreadProjection;
  /** The runs feature's send (`POST /threads/:id/messages` without the HTTP layer). */
  readonly send: (
    threadId: string,
    input: SendInput & { readonly mode: ThreadMode },
  ) => Promise<SendResult>;
  /** The HTTP response for a refused send. */
  readonly failure: (result: Exclude<SendResult, { kind: "accepted" }>) => Response;
  /** 400 for a request that fails its schema. */
  readonly invalid: (error: z.core.$ZodError) => Response;
  readonly now?: () => number;
  readonly context: Context;
};

export function registerOutsideReadRoute(input: OutsideReadRouteInput): void {
  const { api, harness, projection, send, failure, invalid, context } = input;
  const now = input.now ?? Date.now;
  const route = apiRoutes.decideOutsideRead;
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
      const { requestId, dir: asked, decision } = c.req.valid("json");
      const thread = projection.thread(id);
      if (thread === undefined || thread.doc.deletedAt !== undefined) {
        return apiErrorResponse({ status: 404, code: "not_found", message: "No such thread" });
      }
      const dir = await realDir(asked);
      if (decision === "allow") {
        await harness.commit(async (tx) => {
          // The row exists, so the seed is never used to create one.
          const doc = await tx.doc(ThreadDocs, id, thread.doc);
          const grants = withGrant(doc.outsideReadGrants, dir, now());
          if (grants !== undefined) doc.outsideReadGrants = grants;
        }, context);
      }
      const result = await send(id, {
        requestId,
        text: decisionText(decision, dir),
        whenBusy: "steer",
        mode: thread.doc.mode,
      });
      if (result.kind !== "accepted") return failure(result);
      return c.json({ ok: true } satisfies AckResponse, 202);
    },
  );
}
