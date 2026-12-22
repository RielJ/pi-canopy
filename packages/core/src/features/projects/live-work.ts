/**
 * What runs in a project now: the threads that block Remove, and the ones Stop all stops. Read from
 * the tree records and each session's activity. A thread without a session has no live work, and
 * asking never starts a host or a session. Shared by the projects, restart and status features.
 */
import type { ProjectId } from "@pi-canopy/shared/keys";
import type { LiveThreadRef } from "@pi-canopy/shared/projects/project";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { TreesParts } from "@/features/trees/feature";

export async function liveThreads({
  records,
  registry,
  projectId,
}: {
  records: TreesParts["records"];
  registry: HarnessRegistry;
  /** Absent: the threads of every project. */
  projectId?: ProjectId | undefined;
}): Promise<LiveThreadRef[]> {
  const threads = records.listThreads({ projectId, archived: true });
  const refs = await Promise.all(
    threads.map(async (thread): Promise<LiveThreadRef | undefined> => {
      const tree = records.getTree(thread.treeId);
      if (tree === undefined || thread.sessionId === null) return undefined;
      const harness = registry.get(tree.harness);
      if (!harness.ok) return undefined;
      const activity = await harness.value.activity({ sessionId: thread.sessionId });
      if (!activity.ok || activity.value.kind === "idle") return undefined;
      return {
        id: thread.id,
        rootId: thread.treeId,
        title: thread.title,
        reason: activity.value.kind === "background" ? "background_run" : "running",
      };
    }),
  );
  return refs.filter((ref) => ref !== undefined);
}
