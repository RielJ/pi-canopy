/** A node's background runs, from its harness. The routes and the member topic read them here. */
import type {
  BackgroundMemberFileResponse,
  BackgroundMemberParams,
  BackgroundMemberRef,
  BackgroundRun,
} from "@pi-canopy/shared/background-runs/background-runs";
import type { HarnessId } from "@pi-canopy/shared/harness";
import type { TranscriptEntry } from "@/features/harness/port/transcript";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { ThreadRecords } from "../records/thread-records";

/** Every answer is undefined for an unknown thread, run or member. */
export interface BackgroundSources {
  harness(threadId: string): HarnessId | undefined;
  runs(threadId: string): Promise<readonly BackgroundRun[] | undefined>;
  memberFile(params: BackgroundMemberParams): Promise<BackgroundMemberFileResponse | undefined>;
  memberTranscript(ref: BackgroundMemberRef): Promise<readonly TranscriptEntry[] | undefined>;
}

export function createBackgroundSources({
  records,
  registry,
}: {
  records: Pick<ThreadRecords, "getThread" | "getTree">;
  registry: HarnessRegistry;
}): BackgroundSources {
  const nodeHarness = (threadId: string): HarnessId | undefined => {
    const thread = records.getThread(threadId);
    return thread === undefined ? undefined : records.getTree(thread.treeId)?.harness;
  };

  /** The node's session and its harness's methods; undefined when it can have no runs. */
  function sourceOf(threadId: string) {
    const id = nodeHarness(threadId);
    const sessionId = records.getThread(threadId)?.sessionId;
    if (id === undefined || sessionId === undefined || sessionId === null) return undefined;
    const harness = registry.get(id);
    if (!harness.ok) return undefined;
    const { backgroundWork } = harness.value.capabilities;
    return backgroundWork.on ? { sessionId, backgroundWork } : undefined;
  }

  return {
    harness: nodeHarness,
    async runs(threadId) {
      if (nodeHarness(threadId) === undefined) return undefined;
      const source = sourceOf(threadId);
      const runs = await source?.backgroundWork.backgroundRuns({ sessionId: source.sessionId });
      return runs?.ok === true ? runs.value : [];
    },
    async memberFile(params) {
      const { id, runId, key, file } = params;
      const source = sourceOf(id);
      const { sessionId } = source ?? {};
      if (source === undefined || sessionId === undefined) return undefined;
      const found = await source.backgroundWork.backgroundMemberFile({
        sessionId,
        runId,
        key,
        file,
      });
      return found.ok ? found.value : undefined;
    },
    async memberTranscript(ref) {
      const { owner, runId, key } = ref;
      const source = sourceOf(owner);
      const { sessionId } = source ?? {};
      if (source === undefined || sessionId === undefined) return undefined;
      const found = await source.backgroundWork.backgroundMemberTranscript({
        sessionId,
        runId,
        key,
      });
      return found.ok ? found.value : undefined;
    },
  };
}
