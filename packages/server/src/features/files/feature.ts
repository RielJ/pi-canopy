/**
 * `GET /threads/:id/files?path=` (spec W10.7): read a file a thread's agent named, from the
 * directory its tools use. That is the build worktree while it exists on disk (a retired build
 * thread loses it, FR-26), else the root's repo. Read-only; see `read-file.ts` for resolution and
 * the refused paths.
 */
import { stat } from "node:fs/promises";
import { zValidator } from "@hono/zod-validator";
import { type ApiError, apiRoutes, type FileView } from "@pi-canopy/shared/api/endpoints";
import type { z } from "zod";
import { apiErrorResponse } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import { defaultModelsPaths } from "@/features/models/paths";
import type { ThreadsFeature } from "@/features/threads/feature";
import { createFileLister, type FileLister } from "./file-list";
import { readThreadFile } from "./read-file";

export type FilesFeatureOptions = {
  readonly threads: Pick<ThreadsFeature, "projection">;
  /**
   * Never readable, even through a link (spec §8). Default: the server's config and data
   * directories and the pi CLI `auth.json`.
   */
  readonly protectedPaths?: readonly string[];
  readonly lister?: FileLister;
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

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

export function createFilesFeature(options: FilesFeatureOptions): ServerFeature {
  const lister = options.lister ?? createFileLister();
  return {
    name: "files",
    routes({ api, paths, modelConfig }) {
      const allowSecrets = modelConfig.allowSecretFiles ?? false;
      const protectedPaths = options.protectedPaths ?? [
        paths.configDir,
        paths.dataDir,
        defaultModelsPaths().authJson,
      ];
      const route = apiRoutes.file;
      api.get(
        route.path,
        zValidator("param", route.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("query", route.query, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const { id } = c.req.valid("param");
          const { path } = c.req.valid("query");
          const projection = options.threads.projection();
          await projection.ready();
          const thread = projection.thread(id);
          const repo =
            thread === undefined ? undefined : projection.thread(thread.doc.rootId)?.doc.repo;
          if (thread === undefined || thread.doc.deletedAt !== undefined || repo === undefined) {
            return apiErrorResponse({ status: 404, code: "not_found", message: "No such thread" });
          }
          const worktree = thread.doc.build?.worktree;
          const inWorktree = worktree !== undefined && (await isDirectory(worktree));
          const dir = inWorktree ? worktree : repo.path;
          const result = await readThreadFile({
            dir,
            path,
            lister,
            protectedPaths,
            allowSecrets,
          });
          switch (result.kind) {
            case "ok": {
              const { kind: _kind, ...file } = result;
              return c.json({
                ...file,
                source: inWorktree ? "worktree" : "repo",
              } satisfies FileView);
            }
            case "invalid":
              return apiErrorResponse({ status: 400, code: "invalid", message: result.message });
            case "secret":
              return apiErrorResponse({ status: 403, code: "secret", message: result.message });
            case "not_found":
              return apiErrorResponse({ status: 404, code: "not_found", message: result.message });
            case "ambiguous":
              return c.json(
                {
                  error: {
                    code: "ambiguous",
                    message: result.message,
                    candidates: result.candidates,
                  },
                } satisfies ApiError,
                409,
              );
          }
        },
      );
    },
  };
}
