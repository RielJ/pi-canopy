/**
 * Where a thread's background runs come from: a node's from its harness, another thread's from the
 * feature that owns it. The routes and the member topic read them through here.
 */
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

/** The background runs of threads that are no node. Undefined for a thread it does not know. */
export interface OtherBackgroundRuns {
  harness(threadId: string): HarnessId | undefined;
  runs(threadId: string): Promise<readonly BackgroundRun[] | undefined>;
  memberFile(params: BackgroundMemberParams): Promise<BackgroundMemberFileResponse | undefined>;
  memberTranscript(ref: BackgroundMemberRef): Promise<readonly TranscriptEntry[] | undefined>;
}

/** Every answer is undefined for an unknown thread, run or member. */
export type BackgroundSources = OtherBackgroundRuns;

export function createBackgroundSources({
  records,
  registry,
  other,
}: {
  records: Pick<ThreadRecords, "getThread" | "getTree">;
  registry: HarnessRegistry;
  other?: OtherBackgroundRuns | undefined;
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
    harness: (threadId) => other?.harness(threadId) ?? nodeHarness(threadId),
    async runs(threadId) {
      const others = await other?.runs(threadId);
      if (others !== undefined) return others;
      if (nodeHarness(threadId) === undefined) return undefined;
      const source = sourceOf(threadId);
      const runs = await source?.backgroundWork.backgroundRuns({ sessionId: source.sessionId });
      return runs?.ok === true ? runs.value : [];
    },
    async memberFile(params) {
      const others = await other?.memberFile(params);
      if (others !== undefined) return others;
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
      const others = await other?.memberTranscript(ref);
      if (others !== undefined) return others;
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
