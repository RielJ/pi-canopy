/**
 * The Next screen (W11.2): `GET /next?rootId=&projectId=` returns the rows, and `source()` lets the sync
 * feature push `next.rows` on the graph topic. Rows are rebuilt from the thread projection and the
 * plan store on each read; `subscribe` fires on any change of either.
 */
import type { Context } from "@earendil-works/chord/context";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import { zValidator } from "@hono/zod-validator";
import { apiRoutes, type NextResponse } from "@pi-canopy/shared/api/endpoints";
import type { NextRow } from "@pi-canopy/shared/api/views";
import { apiErrorResponse } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import type { ThreadsFeature } from "@/features/threads/feature";
import { inScope, type ListScope } from "@/features/threads/views/views";
import { loadNeedsYouMeta } from "./needs-you-meta";
import { buildNextRows } from "./next-rows";

/** What the sync feature reads to push `next.rows`. */
export type NextSource = {
  /** The sorted rows of the threads in `scope` (FR-P4), or of every root. */
  rows(scope?: ListScope): Promise<NextRow[]>;
  /** Called synchronously after any projection or plan change. Returns the unsubscribe function. */
  subscribe(listener: () => void): () => void;
};

export type NextFeature = ServerFeature & {
  /** Available once the routes are built (before `listening`). */
  source(): NextSource;
};

export function createNextFeature({
  threads,
  context = BACKGROUND_CONTEXT,
}: {
  threads: Pick<ThreadsFeature, "projection" | "plans">;
  context?: Context;
}): NextFeature {
  let built: NextSource | undefined;

  function createSource(harness: Harness): NextSource {
    const projection = threads.projection();
    const plans = threads.plans();
    return {
      async rows(scope = {}) {
        await Promise.all([projection.ready(), plans.ready()]);
        const metas = new Map<string, string>();
        await Promise.all(
          projection.threads().map(async (thread) => {
            if (thread.doc.deletedAt !== undefined) return;
            if (!inScope(projection, thread, scope)) return;
            const status = projection.status(thread.id);
            if (status?.kind !== "needs_you") return;
            metas.set(
              thread.id,
              await loadNeedsYouMeta({
                harness,
                conversationId: thread.conversationId,
                cause: status.cause,
                context,
              }),
            );
          }),
        );
        return buildNextRows(projection, plans, {
          ...scope,
          needsYouMeta: (id) => metas.get(id),
        });
      },
      subscribe(listener) {
        const offProjection = projection.subscribe(() => listener());
        const offPlans = plans.subscribe(() => listener());
        return () => {
          offProjection();
          offPlans();
        };
      },
    };
  }

  return {
    name: "next",
    source() {
      if (built === undefined) throw new Error("next source is not built yet");
      return built;
    },
    routes({ api, harness }) {
      const source = createSource(harness);
      built = source;
      api.get(
        apiRoutes.next.path,
        zValidator("query", apiRoutes.next.query, (result) =>
          result.success
            ? undefined
            : apiErrorResponse({
                status: 400,
                code: "bad_request",
                message: result.error.issues[0]?.message ?? "invalid request",
              }),
        ),
        async (c) => {
          const { rootId, projectId } = c.req.valid("query");
          return c.json({ rows: await source.rows({ rootId, projectId }) } satisfies NextResponse);
        },
      );
    },
  };
}
