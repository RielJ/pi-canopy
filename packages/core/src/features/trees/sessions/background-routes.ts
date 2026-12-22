/** A thread's background runs, and one member's prompt or output. */
import type {
  BackgroundMemberFileResponse,
  BackgroundMemberParams,
  BackgroundRun,
} from "@pi-canopy/shared/background-runs/background-runs";
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { Hono } from "hono";
import { ApiRouteError } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { ThreadRecords } from "../records/thread-records";

/** The background runs of threads that are no node. Undefined for a thread it does not know. */
export interface OtherBackgroundRuns {
  runs(threadId: string): Promise<readonly BackgroundRun[] | undefined>;
  memberFile(params: BackgroundMemberParams): Promise<BackgroundMemberFileResponse | undefined>;
}

const notFound = (message: string): ApiRouteError =>
  new ApiRouteError({ status: 404, code: "not_found", message });

export function registerBackgroundRoutes({
  api,
  records,
  registry,
  other,
}: {
  api: Hono<ApiEnv>;
  records: Pick<ThreadRecords, "getThread" | "getTree">;
  registry: HarnessRegistry;
  other?: OtherBackgroundRuns | undefined;
}): void {
  /** The node's session and its harness's methods; undefined when it can have no runs. */
  function sourceOf(threadId: string) {
    const thread = records.getThread(threadId);
    const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
    if (thread === undefined || tree === undefined) throw notFound(`No thread ${threadId}`);
    const harness = registry.get(tree.harness);
    if (thread.sessionId === null || !harness.ok) return undefined;
    const { backgroundWork } = harness.value.capabilities;
    return backgroundWork.on ? { sessionId: thread.sessionId, backgroundWork } : undefined;
  }

  registerRoute<typeof contractRoutes.listBackgroundRuns, ApiEnv>(
    api,
    contractRoutes.listBackgroundRuns,
    async ({ params: { id } }) => {
      const others = await other?.runs(id);
      if (others !== undefined) return { runs: [...others] };
      const source = sourceOf(id);
      const { sessionId } = source ?? {};
      if (source === undefined || sessionId === undefined) return { runs: [] };
      const runs = await source.backgroundWork.backgroundRuns({ sessionId });
      return { runs: runs.ok ? [...runs.value] : [] };
    },
  );

  registerRoute<typeof contractRoutes.backgroundMemberFile, ApiEnv>(
    api,
    contractRoutes.backgroundMemberFile,
    async ({ params }) => {
      const others = await other?.memberFile(params);
      if (others !== undefined) return others;
      const { id, runId, key, file } = params;
      const source = sourceOf(id);
      const found = await source?.backgroundWork.backgroundMemberFile({
        sessionId: source.sessionId,
        runId,
        key,
        file,
      });
      if (found?.ok !== true) throw notFound(`No member ${key} in run ${runId}`);
      return found.value;
    },
  );
}
