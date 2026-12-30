/**
 * The threads of a tree whose turn or background work runs now, or that wait for a shell command
 * they left running.
 */
import type { LiveThreadRef } from "@pi-canopy/shared/projects/project";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { ThreadRecords, TreeRecord } from "../records/thread-records";
import { commandWaitMs } from "../sessions/node-sessions";

export async function liveThreads({
  tree,
  records,
  registry,
}: {
  readonly tree: Pick<TreeRecord, "id" | "harness">;
  readonly records: Pick<ThreadRecords, "listThreads">;
  readonly registry: Pick<HarnessRegistry, "get">;
}): Promise<LiveThreadRef[]> {
  const harness = registry.get(tree.harness);
  if (!harness.ok) return [];
  const live: LiveThreadRef[] = [];
  for (const thread of records.listThreads({ treeId: tree.id, archived: true })) {
    if (thread.sessionId === null) continue;
    const { sessionId } = thread;
    const activity = await harness.value.activity({ sessionId });
    if (!activity.ok) continue;
    const isIdle = activity.value.kind === "idle";
    if (isIdle && commandWaitMs(await harness.value.commandAges({ sessionId })) === 0) continue;
    live.push({
      id: thread.id,
      rootId: tree.id,
      title: thread.title,
      reason: isIdle || activity.value.kind === "background" ? "background_run" : "running",
    });
  }
  return live;
}
