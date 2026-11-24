/**
 * The Improve feature (W13): `GET /improve` and `PUT /improve/config`. The repo path resolves per
 * request (`improve-config.ts`), so a saved path takes effect at once, with no restart (W13.6).
 */
import { zValidator } from "@hono/zod-validator";
import { apiRoutes, type ImproveStateResponse } from "@pi-canopy/shared/api/endpoints";
import type { z } from "zod";
import { apiErrorResponse } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import type { ThreadsFeature } from "@/features/threads/feature";
import { resolveRepo } from "@/features/threads/repo";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { resolveImproveRepoPath, saveImproveRepoPath } from "./improve-config";

export type ImproveFeatureOptions = {
  readonly threads: ThreadsFeature;
  /** Where the git fallback looks (W13.1). Default: this file's directory. */
  readonly sourceDir?: string;
};

/** The live Improve root's id, or null before the first Start. */
export function improveRootId(projection: ThreadProjection): string | null {
  const root = projection
    .threads()
    .find(
      (thread) =>
        thread.doc.kind === "head" &&
        thread.doc.system === "improve" &&
        thread.doc.deletedAt === undefined,
    );
  return root?.id ?? null;
}

function badRequest(error: z.core.$ZodError): Response {
  const issue = error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : `${issue.path.join(".")}: `;
  return apiErrorResponse({
    status: 400,
    code: "bad_request",
    message: `${where}${issue?.message ?? "invalid request"}`,
  });
}

/** FR-1, as `POST /roots`: a bad `repoPath` is `repo_invalid`, not a generic `bad_request`. */
function configInvalid(error: z.core.$ZodError): Response {
  const repoIssue = error.issues.find((issue) => issue.path[0] === "repoPath");
  if (repoIssue === undefined) return badRequest(error);
  return apiErrorResponse({ status: 400, code: "repo_invalid", message: repoIssue.message });
}

export function createImproveFeature(options: ImproveFeatureOptions): ServerFeature {
  const sourceDir = options.sourceDir ?? import.meta.dirname;
  // One config write at a time: each rewrites the whole file from what it read.
  let configQueue: Promise<unknown> = Promise.resolve();

  return {
    name: "improve",
    routes({ api, paths }) {
      const projection = options.threads.projection();
      const repoPath = () => resolveImproveRepoPath({ configJson: paths.configJson, sourceDir });
      async function state(): Promise<ImproveStateResponse> {
        await projection.ready();
        return { repoPath: await repoPath(), rootId: improveRootId(projection) };
      }

      api.get(apiRoutes.improveState.path, async (c) => c.json(await state()));

      api.put(
        apiRoutes.improveConfig.path,
        zValidator("json", apiRoutes.improveConfig.body, (result) =>
          result.success ? undefined : configInvalid(result.error),
        ),
        async (c) => {
          const check = await resolveRepo({ repoPath: c.req.valid("json").repoPath });
          if (check.kind === "invalid") {
            return apiErrorResponse({ status: 400, code: "repo_invalid", message: check.message });
          }
          const save = configQueue.then(() =>
            saveImproveRepoPath({ configJson: paths.configJson, repoPath: check.repo.path }),
          );
          configQueue = save.catch(() => undefined);
          await save;
          return c.json(await state());
        },
      );
    },
  };
}
