/** The chat side panel's reads: a node's overview, the diff of its work, and one of its files. */
import type { FileView } from "@pi-canopy/shared/side-panel/side-panel";
import type { ThreadId } from "@pi-canopy/shared/keys";
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { Hono } from "hono";
import { etag } from "hono/etag";
import { ApiRouteError } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import { createFileLister } from "@/features/files/file-list";
import { readBranchFile } from "@/features/files/read-branch-file";
import { type FileResult, readThreadFile } from "@/features/files/read-file";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import { notFound } from "../cards/answer-card";
import type { ThreadRecord, ThreadRecords, TreeRecord } from "../records/thread-records";
import { commitOf } from "../worktrees/worktree-git";
import type { WorkClock } from "../work-time/work-clock";
import type { Worktrees } from "../worktrees/worktrees";
import { readAllowSecrets } from "./allow-secrets";
import { createReadTranscript, nodeOverview } from "./node-overview";
import { createNodePlaces } from "./node-place";
import { branchDiff, folderDiff } from "./work-diff";

function fileOrThrow(result: FileResult): Omit<FileView, "source"> {
  switch (result.kind) {
    case "ok": {
      const { kind: _kind, ...file } = result;
      return file;
    }
    case "invalid":
      throw new ApiRouteError({ status: 400, code: "invalid", message: result.message });
    case "secret":
      throw new ApiRouteError({ status: 403, code: "secret", message: result.message });
    case "not_found":
      throw notFound(result.message);
    case "ambiguous":
      throw new ApiRouteError({
        status: 409,
        code: "ambiguous",
        message: `${result.message}: ${result.candidates.join(", ")}`,
      });
    default: {
      const _exhaustive: never = result;
      return _exhaustive;
    }
  }
}

export function registerSidePanelRoutes({
  api,
  records,
  registry,
  worktrees,
  protectedPaths,
  configJson,
  workedMs,
}: {
  api: Hono<ApiEnv>;
  records: Pick<ThreadRecords, "getThread" | "getTree">;
  registry: Pick<HarnessRegistry, "get">;
  worktrees: Pick<Worktrees, "recordOf">;
  /** Canopy's own data and config, which no file read opens. */
  protectedPaths: readonly string[];
  /** Read on each file request, so a change needs no restart. */
  configJson: string;
  /** Undefined for a node with no time of its own yet. */
  workedMs: WorkClock["workedMs"];
}): void {
  const placeOf = createNodePlaces({ records, worktrees });
  const readTranscript = createReadTranscript({ records, registry });
  const lister = createFileLister();

  function nodeOf(id: ThreadId): { readonly thread: ThreadRecord; readonly tree: TreeRecord } {
    const thread = records.getThread(id);
    const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
    if (thread === undefined || tree === undefined) throw notFound(`No thread ${id}`);
    return { thread, tree };
  }

  registerRoute<typeof contractRoutes.overview, ApiEnv>(
    api,
    contractRoutes.overview,
    async ({ params: { id } }) => {
      const { thread } = nodeOf(id);
      const overview = nodeOverview({ thread, entries: await readTranscript(thread) });
      // The time the node's card shows, which leaves out what the transcript cannot tell: waiting.
      return { ...overview, workingMs: Math.round(workedMs(id) ?? overview.workingMs) };
    },
  );

  // An open Files tab asks every few seconds, and a diff can be megabytes: unchanged, it is a 304.
  api.use(contractRoutes.diff.path, etag());
  registerRoute<typeof contractRoutes.diff, ApiEnv>(
    api,
    contractRoutes.diff,
    async ({ params: { id }, context }) => {
      context.header("Cache-Control", "private, no-cache");
      const place = await placeOf(nodeOf(id).thread);
      // Without a worktree of its own a node has no work of its own.
      if (place === undefined || !place.isOwn) return { patch: "" };
      const { path, repoPath, branch, baseSha } = place.record;
      if (!place.isOnDisk && branch === null) return { patch: "" };
      if (!place.isOnDisk && (await commitOf(repoPath, `refs/heads/${branch}`)) === undefined) {
        throw notFound(`This node's folder and its branch ${branch} are gone.`);
      }
      const diff =
        place.isOnDisk || branch === null
          ? await folderDiff({ path, baseSha })
          : await branchDiff({ repoPath, branch, baseSha });
      if (diff.kind === "ok") return { patch: diff.patch };
      throw new ApiRouteError({
        status: 500,
        code: "internal",
        message: `The diff could not be read. ${diff.message}`,
      });
    },
  );

  registerRoute<typeof contractRoutes.file, ApiEnv>(
    api,
    contractRoutes.file,
    async ({ params: { id }, query: { path } }) => {
      const { thread, tree } = nodeOf(id);
      const place = await placeOf(thread);
      const allowSecrets = await readAllowSecrets(configJson);
      const read = async (dir: string) =>
        fileOrThrow(await readThreadFile({ dir, path, lister, protectedPaths, allowSecrets }));
      const repo = tree.repo.path;
      if (place === undefined) return { ...(await read(repo)), source: "repo" };
      const { record, isOnDisk } = place;
      if (isOnDisk) return { ...(await read(record.path)), source: "worktree" };
      if (record.branch !== null) {
        const found = await readBranchFile({
          repo,
          branch: record.branch,
          worktree: record.path,
          path,
          allowSecrets,
        });
        if (found.kind === "read") return { ...fileOrThrow(found.result), source: "branch" };
      }
      return { ...(await read(repo)), source: "root" };
    },
  );
}
