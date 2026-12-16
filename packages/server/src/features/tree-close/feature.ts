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
import type { ThreadProjection } from "@/features/threads/views/projection";
import type { PiTreeClose } from "@/features/pi-trees/close/pi-tree-close";
import type { LiveThreadRef } from "@pi-canopy/shared/projects/project";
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

function treeBusy(result: {
  readonly message: string;
  readonly liveThreads: readonly LiveThreadRef[];
}) {
  return Response.json(
    {
      error: { code: "tree_busy", message: result.message, liveThreads: [...result.liveThreads] },
    } satisfies ApiError,
    { status: 409 },
  );
}

/** Close and Reopen of pi trees; the routes hand a root it owns to it. */
export type PiTreeCloser = Pick<PiTreeClose, "owns" | "close" | "reopen">;

/**
 * The pi tree `threadId` names, with its closer: a pi HEAD itself, or the pi feature tree of a
 * driver (its `featureRootId`, as for thread trees). Undefined: a thread tree, or no pi trees.
 */
export function piCloseTarget(
  projection: Pick<ThreadProjection, "thread">,
  closer: PiTreeCloser | undefined,
  threadId: string,
): { readonly closer: PiTreeCloser; readonly rootId: string } | undefined {
  if (closer === undefined) return undefined;
  if (closer.owns(threadId)) return { closer, rootId: threadId };
  const doc = projection.thread(threadId)?.doc;
  const rootId = doc?.kind === "head" ? undefined : doc?.featureRootId;
  return rootId !== undefined && closer.owns(rootId) ? { closer, rootId } : undefined;
}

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
  const piTarget = (threadId: string) => piCloseTarget(threads.projection(), pi(), threadId);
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
          const piTree = piTarget(threadId);
          if (piTree !== undefined) {
            const result = await piTree.closer.close({
              threadId: piTree.rootId,
              ...c.req.valid("json"),
            });
            if (result.kind === "busy") return treeBusy(result);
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
              return treeBusy(result);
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
          const piTree = piTarget(input.threadId);
          const result =
            piTree === undefined
              ? await service.reopen(input)
              : await piTree.closer.reopen({ ...input, threadId: piTree.rootId });
          if (result.kind !== "reopened") return refusal(result);
          return c.json({ rootId: result.rootId } satisfies ReopenTreeResponse);
        },
      );
    },
  };
}
