/**
 * The Close and Reopen routes (`POST /threads/:id/close-tree`, `POST /threads/:id/reopen-tree`).
 * List it after the runs feature: Close reads run state through the projection's runtime source,
 * which runs installs.
 */
import { BACKGROUND_CONTEXT, type Context } from "@earendil-works/chord/context";
import { zValidator } from "@hono/zod-validator";
import {
  type ApiError,
  apiRoutes,
  type CloseTreeResponse,
  type ReopenTreeResponse,
} from "@pi-canopy/shared/api/endpoints";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import type { ThreadsFeature } from "@/features/threads/feature";
import type { PiTreeClose } from "@/features/pi-trees/close/pi-tree-close";
import { late } from "@/lib/late";
import { createTreeClose, type TreeClose } from "./tree-close";

export type TreeCloseFeature = ServerFeature & {
  /** The service; available from this feature's `routes` hook on. */
  service(): TreeClose;
};

function refusal(result: { readonly kind: "not_found" | "conflict"; readonly message: string }) {
  return result.kind === "not_found"
    ? apiErrorResponse({ status: 404, code: "not_found", message: result.message })
    : apiErrorResponse({ status: 409, code: "conflict", message: result.message });
}

/** Close and Reopen of pi trees; the routes hand a root it owns to it. */
export type PiTreeCloser = Pick<PiTreeClose, "owns" | "close" | "reopen">;

export function createTreeCloseFeature({
  threads,
  pi = () => undefined,
  context = BACKGROUND_CONTEXT,
}: {
  threads: Pick<ThreadsFeature, "projection">;
  /** Read per request: the pi trees feature builds it in its own `routes`. */
  pi?: () => PiTreeCloser | undefined;
  context?: Context;
}): TreeCloseFeature {
  const built = late<TreeClose>("tree close");
  return {
    name: "tree-close",
    service: built.get,
    routes({ api, harness, paths, log }) {
      const service = createTreeClose({
        harness,
        projection: threads.projection(),
        dataDir: paths.dataDir,
        log,
        context,
      });
      built.set(service);

      const close = apiRoutes.closeTree;
      api.post(
        close.path,
        zValidator("param", close.params, (r) => (r.success ? undefined : badRequest(r.error))),
        zValidator("json", close.body, (r) => (r.success ? undefined : badRequest(r.error))),
        async (c) => {
          const threadId = c.req.valid("param").id;
          const piClose = pi();
          if (piClose?.owns(threadId) === true) {
            const result = await piClose.close({ threadId, ...c.req.valid("json") });
            if (result.kind !== "closed") return refusal(result);
            const { kind: _kind, ...body } = result;
            return c.json({
              ...body,
              wipCommits: [...body.wipCommits],
              worktreeFailures: [...body.worktreeFailures],
            } satisfies CloseTreeResponse);
          }
          const result = await service.close({ threadId, ...c.req.valid("json") });
          switch (result.kind) {
            case "closed": {
              const { kind: _kind, ...body } = result;
              return c.json(body satisfies CloseTreeResponse);
            }
            case "busy":
              return Response.json(
                {
                  error: {
                    code: "tree_busy",
                    message: result.message,
                    liveThreads: [...result.liveThreads],
                  },
                } satisfies ApiError,
                { status: 409 },
              );
            case "not_found":
            case "conflict":
              return refusal(result);
            default: {
              const exhaustive: never = result;
              return exhaustive;
            }
          }
        },
      );

      const reopen = apiRoutes.reopenTree;
      api.post(
        reopen.path,
        zValidator("param", reopen.params, (r) => (r.success ? undefined : badRequest(r.error))),
        zValidator("json", reopen.body, (r) => (r.success ? undefined : badRequest(r.error))),
        async (c) => {
          const input = {
            threadId: c.req.valid("param").id,
            requestId: c.req.valid("json").requestId,
          };
          const piClose = pi();
          const result =
            piClose?.owns(input.threadId) === true
              ? await piClose.reopen(input)
              : await service.reopen(input);
          if (result.kind !== "reopened") return refusal(result);
          return c.json({ rootId: result.rootId } satisfies ReopenTreeResponse);
        },
      );
    },
  };
}
