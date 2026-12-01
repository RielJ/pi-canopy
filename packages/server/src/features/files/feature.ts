/**
 * `GET /threads/:id/files?path=` (spec W10.7): read a file a thread's agent named, from the
 * directory its tools use. That is the build worktree while it exists on disk; a retired build
 * thread (FR-26) reads its branch, or the root's repo once the branch is gone too. Read-only; see
 * `read-file.ts` and `read-branch-file.ts` for resolution and the refused paths.
 */
import { stat } from "node:fs/promises";
import { zValidator } from "@hono/zod-validator";
import { type ApiError, apiRoutes, type FileView } from "@pi-canopy/shared/api/endpoints";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import { defaultModelsPaths } from "@/features/models/paths";
import type { ThreadsFeature } from "@/features/threads/feature";
import { createFileLister, type FileLister } from "./file-list";
import { readBranchFile } from "./read-branch-file";
import { type FileResult, isInsideDir, readThreadFile } from "./read-file";

export type FilesFeatureOptions = {
  readonly threads: Pick<ThreadsFeature, "projection">;
  /**
   * Never readable, even through a link (spec §8). Default: the server's config and data
   * directories and the pi CLI `auth.json`.
   */
  readonly protectedPaths?: readonly string[];
  readonly lister?: FileLister;
};

async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Read from the thread's tool directory: the build worktree while it is on disk; for a retired
 * build thread its branch (`git show`), else the root's checkout (`root`); `repo` for a thread
 * that never built. A build thread's absolute path into the root's checkout (not its worktree)
 * reads the checkout (`repo`): agents keep gitignored notes there, such as `.pi/plans/`, that the
 * worktree never has.
 */
async function resolveFile({
  build,
  repo,
  ...read
}: {
  build: ThreadDoc["build"];
  repo: string;
  path: string;
  lister: FileLister;
  protectedPaths: readonly string[];
  allowSecrets: boolean;
}): Promise<{ result: FileResult; source: FileView["source"] }> {
  const inCheckout =
    build !== undefined &&
    (await isInsideDir(repo, read.path)) &&
    !(await isInsideDir(build.worktree, read.path));
  if (build === undefined || inCheckout) {
    return { result: await readThreadFile({ dir: repo, ...read }), source: "repo" };
  }
  if (await isDirectory(build.worktree)) {
    return { result: await readThreadFile({ dir: build.worktree, ...read }), source: "worktree" };
  }
  const fromBranch = await readBranchFile({
    repo,
    branch: build.branch,
    worktree: build.worktree,
    path: read.path,
    allowSecrets: read.allowSecrets,
  });
  if (fromBranch.kind === "read") return { result: fromBranch.result, source: "branch" };
  return { result: await readThreadFile({ dir: repo, ...read }), source: "root" };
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
          const { result, source } = await resolveFile({
            build: thread.doc.build,
            repo: repo.path,
            path,
            lister,
            protectedPaths,
            allowSecrets,
          });
          switch (result.kind) {
            case "ok": {
              const { kind: _kind, ...file } = result;
              return c.json({ ...file, source } satisfies FileView);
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
