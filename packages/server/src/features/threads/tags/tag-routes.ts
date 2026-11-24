/** `POST /threads/:id/tags/accept` and `/tags/dismiss` (FR-11a). Both answer with the updated row. */
import { zValidator } from "@hono/zod-validator";
import { apiRoutes, type ThreadRowResponse } from "@pi-canopy/shared/api/endpoints";
import type { Hono } from "hono";
import type { z } from "zod";
import { apiErrorResponse } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import type { ThreadUpdates } from "../update/thread-update";

type TagRoutesInput = {
  readonly api: Hono<ApiEnv>;
  /** Runs each tag change on the queue shared with `PATCH /threads/:id`. */
  readonly updates: ThreadUpdates;
  /** 400 for a request that fails its schema. */
  readonly invalid: (error: z.core.$ZodError) => Response;
};

export function registerTagRoutes(input: TagRoutesInput): void {
  const { api, updates, invalid } = input;
  const routes = [
    [apiRoutes.acceptTag, "accept"],
    [apiRoutes.dismissTag, "dismiss"],
  ] as const;
  for (const [route, action] of routes) {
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
        const { tag } = c.req.valid("json");
        const result = await updates.tag({ threadId: id, tag, action });
        switch (result.kind) {
          case "updated":
            return Response.json({ thread: result.thread } satisfies ThreadRowResponse);
          case "not_found":
            return apiErrorResponse({ status: 404, code: "not_found", message: result.message });
          case "conflict":
            return apiErrorResponse({ status: 409, code: "conflict", message: result.message });
          default: {
            const exhaustive: never = result;
            return exhaustive;
          }
        }
      },
    );
  }
}
