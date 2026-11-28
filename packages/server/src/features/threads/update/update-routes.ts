/** `PATCH /threads/:id`: the thread row edit. Answers with the updated row. */
import { zValidator } from "@hono/zod-validator";
import { apiRoutes, type PatchThreadResponse } from "@pi-canopy/shared/api/endpoints";
import type { Hono } from "hono";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import type { ThreadUpdates } from "./thread-update";

type UpdateRoutesInput = {
  readonly api: Hono<ApiEnv>;
  /** Runs each patch on the queue shared with the tag routes. */
  readonly updates: Pick<ThreadUpdates, "update">;
};

export function registerUpdateRoutes(input: UpdateRoutesInput): void {
  const { api, updates } = input;

  api.patch(
    apiRoutes.patchThread.path,
    zValidator("param", apiRoutes.patchThread.params, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    zValidator("json", apiRoutes.patchThread.body, (result) =>
      result.success ? undefined : badRequest(result.error),
    ),
    async (c) => {
      const { id } = c.req.valid("param");
      const result = await updates.update({ threadId: id, patch: c.req.valid("json") });
      switch (result.kind) {
        case "updated":
          return Response.json({ thread: result.thread } satisfies PatchThreadResponse);
        case "not_found":
          return apiErrorResponse({ status: 404, code: "not_found", message: result.message });
        case "invalid_model":
        case "invalid_dependencies":
          return apiErrorResponse({ status: 400, code: "bad_request", message: result.message });
        case "cycle":
          return apiErrorResponse({ status: 400, code: "cycle", message: result.message });
        case "closed":
          return apiErrorResponse({ status: 409, code: "conflict", message: result.message });
        default: {
          const exhaustive: never = result;
          return exhaustive;
        }
      }
    },
  );
}
