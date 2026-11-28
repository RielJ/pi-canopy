/** The counts of `GET /status` (loop factory FR-Q3, FR-U1). Pure. */
import type { StatusView } from "@pi-canopy/shared/projects/status-view";
import type { ModelRef } from "@pi-canopy/shared/threads/run-settings";
import type { BuildLimits, ProjectOf } from "@/features/build/queue";
import type { RunActivity } from "@/features/runs/feature";
import type { BuildInfo } from "./build-info";

/**
 * `running` and `queued` cover the threads of `projectId`, or every thread without one. Without a
 * `projectOf` every thread is in the one bucket, so a `projectId` filters nothing.
 */
export function statusView({
  activity,
  limits,
  projectOf,
  projectId,
  build,
  model,
}: {
  activity: RunActivity;
  limits: BuildLimits;
  projectOf: ProjectOf | undefined;
  projectId: string | undefined;
  build: BuildInfo;
  /** Absent: the response has no `model` and the card says "Global default". */
  model: ModelRef | undefined;
}): StatusView {
  const inProject = (threadId: string): boolean =>
    projectId === undefined || projectOf === undefined || projectOf(threadId) === projectId;
  return {
    ...build,
    running: activity.active.filter(inProject).length,
    queued: activity.buildsQueued.filter(inProject).length,
    buildsRunning: activity.buildsRunning.filter(inProject).length,
    ...(projectId === undefined
      ? {}
      : { buildLimit: limits.projectLimit(projectId) ?? limits.globalCap }),
    ...(model === undefined ? {} : { model }),
  };
}
