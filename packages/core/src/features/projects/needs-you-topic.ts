/**
 * How many threads need the user, per project, and the `projects` sync topic that sends it: one
 * `projects.needsYou` with every project, then one more each time a count changed.
 */
import type { ProjectId } from "@pi-canopy/shared/keys";
import type { Project } from "@pi-canopy/shared/projects/project";
import type { Logger } from "pino";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { TopicRegistry } from "@/features/sync/topics";
import type { TreesFeature, TreesParts } from "@/features/trees/feature";
import { createActivityWatch } from "@/features/trees/sync/activity-watch";
import { coalesced, createSerial, gate } from "@/features/trees/sync/serial";

/** The `needs-you` rows of Your turn, counted per project, so the two never disagree. */
export async function needsYouCounts({
  records,
  readModel,
}: Pick<TreesParts, "records" | "readModel">): Promise<ReadonlyMap<ProjectId, number>> {
  const projectOf = new Map(records.listTrees().map((tree) => [tree.id, tree.projectId]));
  const counts = new Map<ProjectId, number>();
  for (const row of await readModel.nextRows({})) {
    const projectId = projectOf.get(row.rootId);
    if (row.group !== "needs-you" || projectId == null) continue;
    counts.set(projectId, (counts.get(projectId) ?? 0) + 1);
  }
  return counts;
}

export function registerProjectsTopic({
  topics,
  trees,
  registry,
  listProjects,
  log,
}: {
  readonly topics: TopicRegistry;
  readonly trees: Pick<TreesFeature, "parts">;
  readonly registry: HarnessRegistry;
  readonly listProjects: () => readonly Project[];
  readonly log: Logger;
}): void {
  topics.register("projects", {
    async subscribe(_params, send) {
      const { records, readModel } = trees.parts();
      let closed = false;
      let sent: string | undefined;
      const snapshotSent = gate();
      const serial = createSerial({
        ready: snapshotSent.ready,
        isClosed: () => closed,
        onError: (error) => log.error({ err: error }, "projects topic update failed"),
      });

      const sendCounts = async (): Promise<void> => {
        const counts = await needsYouCounts({ records, readModel });
        const projects = listProjects().map(({ id }) => ({
          projectId: id,
          needsYou: counts.get(id) ?? 0,
        }));
        const json = JSON.stringify(projects);
        if (closed || json === sent) return;
        sent = json;
        send({ type: "projects.needsYou", projects });
      };
      const refresh = coalesced(serial, sendCounts);

      const activity = createActivityWatch({ records, registry, onActivity: refresh });
      const stopChanges = records.onChange((change) => {
        const treeId = change.kind === "tree" ? change.id : records.getThread(change.id)?.treeId;
        if (treeId !== undefined) activity.watchTree(treeId);
        refresh();
      });
      const close = (): void => {
        closed = true;
        stopChanges();
        activity.close();
      };

      try {
        for (const tree of records.listTrees()) activity.watchTree(tree.id);
        await sendCounts();
        snapshotSent.open();
        return close;
      } catch (error) {
        close();
        throw error;
      }
    },
  });
}
