/** The threads of a tree whose turn or background work runs now. */
import type { LiveThreadRef } from "@pi-canopy/shared/projects/project";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { ThreadRecords, TreeRecord } from "../records/thread-records";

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
    const activity = await harness.value.activity({ sessionId: thread.sessionId });
    if (!activity.ok || activity.value.kind === "idle") continue;
    live.push({
      id: thread.id,
      rootId: tree.id,
      title: thread.title,
      reason: activity.value.kind === "background" ? "background_run" : "running",
    });
  }
  return live;
}
