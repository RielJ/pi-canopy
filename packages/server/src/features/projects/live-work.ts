/**
 * Live work of a project (loop factory FR-P6): the threads that block Remove, and the threads Stop
 * all touches. Read from the thread projection, whose runtime merges the run tracker and the build
 * queue.
 */
import type { LiveThreadRef } from "@pi-canopy/shared/projects/project";
import type { RunsFeature } from "@/features/runs/feature";
import type { ProjectedThread, ThreadProjection } from "@/features/threads/views/projection";
import { isLive, projectIdOf } from "@/features/threads/views/views";

/** Whether a driver thread is awake (FR-I13). Wave 2 wires it; until then no driver is awake. */
export type IsDriverAwake = (threadId: string) => boolean;

export const NO_DRIVER_AWAKE: IsDriverAwake = () => false;

/** Stops one thread's run and queued build (`RunsFeature.stop`). */
export type ProjectWork = Pick<RunsFeature, "stop">;

type StopResult = Awaited<ReturnType<ProjectWork["stop"]>>;

/** Every thread of `projectId`'s roots, live or tombstoned. */
export function projectThreads(
  projection: ThreadProjection,
  projectId: string,
): readonly ProjectedThread[] {
  return projection.threads().filter((thread) => projectIdOf(projection, thread) === projectId);
}

/** Why `thread` blocks Remove, or null. One reason per thread, the most active first. */
function blockReason(
  projection: ThreadProjection,
  thread: ProjectedThread,
  isDriverAwake: IsDriverAwake,
): LiveThreadRef["reason"] | null {
  const runtime = projection.runtime(thread.id);
  if (runtime.run === "active") return "running";
  if (runtime.queuePosition !== null) return "queued";
  if (runtime.needsYou === "merge_conflict") return "merge_conflict";
  if (isDriverAwake(thread.id)) return "driver_awake";
  return null;
}

/** The live threads of `projectId` that block Remove (FR-P6), in id order. */
export function liveThreads({
  projection,
  projectId,
  isDriverAwake,
}: {
  projection: ThreadProjection;
  projectId: string;
  isDriverAwake: IsDriverAwake;
}): LiveThreadRef[] {
  const refs: LiveThreadRef[] = [];
  for (const thread of projectThreads(projection, projectId)) {
    if (!isLive(thread)) continue;
    const reason = blockReason(projection, thread, isDriverAwake);
    if (reason === null) continue;
    refs.push({ id: thread.id, rootId: thread.doc.rootId, title: thread.doc.title, reason });
  }
  return refs.sort((a, b) => Number(a.id) - Number(b.id));
}

/**
 * Stop all (FR-P6): stop every live thread of `projectId` that runs or waits in the build queue.
 * `aborted` lists the threads that were running, `dequeued` those that were queued. A refused stop
 * goes to `onFailure` and is in neither list.
 */
export async function stopAll({
  projection,
  projectId,
  work,
  onFailure,
}: {
  projection: ThreadProjection;
  projectId: string;
  work: ProjectWork;
  onFailure: (threadId: string, result: StopResult) => void;
}): Promise<{ aborted: string[]; dequeued: string[] }> {
  const aborted: string[] = [];
  const dequeued: string[] = [];
  for (const thread of projectThreads(projection, projectId)) {
    if (!isLive(thread)) continue;
    const runtime = projection.runtime(thread.id);
    const running = runtime.run === "active";
    const queued = runtime.queuePosition !== null;
    if (!running && !queued) continue;
    const result = await work.stop(thread.id);
    if (result.kind !== "accepted") {
      onFailure(thread.id, result);
      continue;
    }
    if (running) aborted.push(thread.id);
    if (queued) dequeued.push(thread.id);
  }
  return { aborted, dequeued };
}
