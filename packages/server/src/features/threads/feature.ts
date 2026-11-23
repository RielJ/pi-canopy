/**
 * The threads server feature: `GET/POST /roots`, `GET /threads`, `PATCH /threads/:id` (spec §5.4),
 * validated with the shared `apiRoutes` schemas, served from the thread projection.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { zValidator } from "@hono/zod-validator";
import {
  apiRoutes,
  type CreateRootResponse,
  type ListRootsResponse,
  type ListThreadsResponse,
  type PatchThreadResponse,
} from "@pi-canopy/shared";
import type { z } from "zod";
import { apiErrorResponse } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import { createThreadProjection, type ThreadProjection } from "./projection";
import { createRootService } from "./roots";
import { ThreadDocs } from "./thread-docs";
import { chatListItem, listRoots, listThreads, rootSummary } from "./views";

/** A `ServerFeature` that also hands its projection to later features (M1.6 runs, M1.7 sync). */
export type ThreadsFeature = ServerFeature & {
  /**
   * The projection. Available from this feature's `routes` hook on, so a feature listed after
   * `threads` may call it in its own `routes`; throws before that.
   */
  projection(): ThreadProjection;
};

function badRequest(error: z.core.$ZodError): Response {
  const issue = error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : `${issue.path.join(".")}: `;
  return apiErrorResponse({
    status: 400,
    code: "bad_request",
    message: `${where}${issue?.message ?? "invalid request"}`,
  });
}

/** FR-1: a bad `repoPath` is `repo_invalid`, not a generic `bad_request`. */
function createRootInvalid(error: z.core.$ZodError): Response {
  const repoIssue = error.issues.find((issue) => issue.path[0] === "repoPath");
  if (repoIssue === undefined) return badRequest(error);
  return apiErrorResponse({ status: 400, code: "repo_invalid", message: repoIssue.message });
}

export function createThreadsFeature(): ThreadsFeature {
  const context = BACKGROUND_CONTEXT;
  let projection: ThreadProjection | undefined;

  return {
    name: "threads",
    projection() {
      if (projection === undefined) throw new Error("threads projection is not built yet");
      return projection;
    },
    routes({ api, harness, log }) {
      const built = createThreadProjection({ harness, log, context });
      projection = built;
      const roots = createRootService({ harness, projection: built, context });

      api.get(apiRoutes.listRoots.path, async (c) => {
        await built.ready();
        return c.json({ roots: listRoots(built) } satisfies ListRootsResponse);
      });

      api.post(
        apiRoutes.createRoot.path,
        zValidator("json", apiRoutes.createRoot.body, (result) =>
          result.success ? undefined : createRootInvalid(result.error),
        ),
        async (c) => {
          await built.ready();
          const result = await roots.createRoot(c.req.valid("json"));
          if (result.kind === "repo_invalid") {
            return apiErrorResponse({ status: 400, code: "repo_invalid", message: result.message });
          }
          const root = rootSummary(built, result.rootId);
          if (root === undefined) throw new Error(`root ${result.rootId} is not in the projection`);
          return c.json(
            { root } satisfies CreateRootResponse,
            result.kind === "created" ? 201 : 200,
          );
        },
      );

      api.get(
        apiRoutes.listThreads.path,
        zValidator("query", apiRoutes.listThreads.query, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          await built.ready();
          const query = c.req.valid("query");
          return c.json({ threads: listThreads(built, query) } satisfies ListThreadsResponse);
        },
      );

      api.patch(
        apiRoutes.patchThread.path,
        zValidator("param", apiRoutes.patchThread.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("json", apiRoutes.patchThread.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          await built.ready();
          const { id } = c.req.valid("param");
          const body = c.req.valid("json");
          if (body.dependsOn !== undefined || body.settings !== undefined) {
            return apiErrorResponse({
              status: 400,
              code: "bad_request",
              message: "only title and archived can be changed yet",
            });
          }
          const thread = built.thread(id);
          if (thread === undefined || thread.doc.deletedAt !== undefined) {
            return apiErrorResponse({ status: 404, code: "not_found", message: "No such thread" });
          }
          await harness.commit(async (tx) => {
            // The row exists, so the seed is never used to create one.
            const row = await tx.doc(ThreadDocs, id, thread.doc);
            if (body.title !== undefined) row.title = body.title;
            if (body.archived !== undefined) row.archived = body.archived;
          }, context);
          // The commit resolves after publication, and the row observer runs at publication.
          const updated = built.thread(id);
          if (updated === undefined) throw new Error(`thread ${id} left the projection`);
          return c.json({ thread: chatListItem(built, updated) } satisfies PatchThreadResponse);
        },
      );
    },
    close() {
      projection?.stop();
    },
  };
}
