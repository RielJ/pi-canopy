/** `POST /threads/:id/tags/accept` and `/tags/dismiss` (FR-11a). Both answer with the updated row. */
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { zValidator } from "@hono/zod-validator";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { apiRoutes, type ThreadRowResponse } from "@pi-canopy/shared/api/endpoints";
import type { Hono } from "hono";
import type { z } from "zod";
import { apiErrorResponse } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import { ThreadDocs } from "../thread-docs";
import type { ProjectedThread, ThreadProjection } from "../views/projection";
import { acceptTag, dismissTag, type TagChange } from "./tag-edits";

type TagRoutesInput = {
  readonly api: Hono<ApiEnv>;
  readonly harness: Harness;
  readonly projection: ThreadProjection;
  readonly context: Context;
  /** The chat-list row of a thread, with the effective run settings. */
  readonly row: (thread: ProjectedThread) => ChatListItem;
  /** 400 for a request that fails its schema. */
  readonly invalid: (error: z.core.$ZodError) => Response;
  /** Runs row writes one at a time, shared with `PATCH /threads/:id`. */
  readonly serial: (run: () => Promise<Response>) => Promise<Response>;
};

export function registerTagRoutes(input: TagRoutesInput): void {
  const { api, harness, projection, context, row, invalid, serial } = input;
  const routes = [
    [apiRoutes.acceptTag, acceptTag],
    [apiRoutes.dismissTag, dismissTag],
  ] as const;
  for (const [route, change] of routes) {
    api.post(
      route.path,
      zValidator("param", route.params, (result) =>
        result.success ? undefined : invalid(result.error),
      ),
      zValidator("json", route.body, (result) =>
        result.success ? undefined : invalid(result.error),
      ),
      (c) =>
        serial(async () => {
          await projection.ready();
          const { id } = c.req.valid("param");
          const { tag } = c.req.valid("json");
          const thread = projection.thread(id);
          if (thread === undefined || thread.doc.deletedAt !== undefined) {
            return apiErrorResponse({ status: 404, code: "not_found", message: "No such thread" });
          }
          const outcome = await harness.commit(async (tx): Promise<TagChange> => {
            const doc = await tx.doc(ThreadDocs, id, thread.doc);
            const result = change(doc, tag);
            if (result.kind === "changed") Object.assign(doc, result.fields);
            return result;
          }, context);
          if (outcome.kind === "conflict") {
            return apiErrorResponse({ status: 409, code: "conflict", message: outcome.message });
          }
          const updated = projection.thread(id);
          if (updated === undefined) throw new Error(`thread ${id} left the projection`);
          return Response.json({ thread: row(updated) } satisfies ThreadRowResponse);
        }),
    );
  }
}
