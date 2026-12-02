/**
 * Stops the processes a node left running (`./node-processes`): a dev server or watcher it started
 * in the background keeps its RAM and its port until something stops it.
 *
 * - `idleMs` (10 minutes, as for extension instances and their browsers) after a node's last run
 *   ends, unless another run is active by then; the timer starts over at every run end.
 * - At once when the node is Done or dropped, or deleted.
 * - At start: a Done or unknown node's leftovers from the last server stop at once, and the other
 *   nodes' get the idle timer.
 * - At close: everything this server tagged, as the server stops (a release swap included).
 */
import type { ProjectedThread, ThreadProjection } from "@/features/threads/views/projection";
import { listTaggedProcesses, stopProcesses, type TaggedProcess } from "./node-processes";

export const PROCESS_IDLE_MS = 600_000;

export type ProcessReaper = {
  /** A node's run ended: arm its idle timer, or stop its processes now if it is settled. */
  runEnded(threadId: string): void;
  /** After the projection's runtime is loaded: clean up what the last server left. */
  start(): Promise<void>;
  /** Stops every process this server tagged and every timer. */
  close(): Promise<void>;
};

function settled(thread: ProjectedThread | undefined): boolean {
  if (thread === undefined || thread.doc.deletedAt !== undefined) return true;
  return thread.doc.lifecycle === "completed" || thread.doc.lifecycle === "dropped";
}

export function createProcessReaper(input: {
  readonly serverKey: string;
  readonly projection: Pick<
    ThreadProjection,
    "ready" | "thread" | "threads" | "runtime" | "runtimeReady" | "subscribe"
  >;
  readonly idleMs?: number;
  readonly list?: (serverKey: string) => Promise<readonly TaggedProcess[]>;
  readonly stop?: (pids: readonly number[]) => Promise<number>;
  readonly log: (message: string) => void;
}): ProcessReaper {
  const { serverKey, projection, idleMs = PROCESS_IDLE_MS, log } = input;
  const list = input.list ?? listTaggedProcesses;
  const stop = input.stop ?? stopProcesses;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Settled nodes already reaped, so a later change to one lists nothing again. */
  const reaped = new Set<string>();
  let started = false;
  let closed = false;

  async function reap(which: (threadId: string) => boolean, why: string): Promise<void> {
    const pids = (await list(serverKey)).filter((p) => which(p.threadId)).map((p) => p.pid);
    if (pids.length === 0) return;
    const count = await stop(pids);
    if (count > 0) log(`stopped ${count} leftover process(es) (${why}): pids ${pids.join(", ")}`);
  }

  function reapLater(which: (threadId: string) => boolean, why: string): void {
    reap(which, why).catch((error: unknown) =>
      log(`could not stop node processes: ${String(error)}`),
    );
  }

  function disarm(threadId: string): void {
    clearTimeout(timers.get(threadId));
    timers.delete(threadId);
  }

  function arm(threadId: string): void {
    disarm(threadId);
    const timer = setTimeout(() => {
      timers.delete(threadId);
      if (closed) return;
      if (projection.runtime(threadId).run === "active") {
        arm(threadId);
        return;
      }
      reapLater((id) => id === threadId, `node ${threadId} idle`);
    }, idleMs);
    timer.unref?.();
    timers.set(threadId, timer);
  }

  function settle(threadId: string): void {
    disarm(threadId);
    if (reaped.has(threadId)) return;
    reaped.add(threadId);
    reapLater((id) => id === threadId, `node ${threadId} settled`);
  }

  const unsubscribe = projection.subscribe((change) => {
    if (!started || closed) return;
    if (settled(projection.thread(change.threadId))) settle(change.threadId);
    // Reopened: a later Done reaps again.
    else reaped.delete(change.threadId);
  });

  return {
    runEnded(threadId) {
      if (closed) return;
      if (settled(projection.thread(threadId))) settle(threadId);
      else arm(threadId);
    },

    async start() {
      // A thread the projection has not loaded yet would look deleted.
      await projection.ready();
      await projection.runtimeReady();
      for (const thread of projection.threads()) {
        if (settled(thread)) reaped.add(thread.id);
      }
      started = true;
      const leftovers = await list(serverKey);
      const live = new Set<string>();
      for (const { threadId } of leftovers) {
        if (!settled(projection.thread(threadId))) live.add(threadId);
      }
      // A running node's run end arms its timer.
      for (const threadId of live) {
        if (projection.runtime(threadId).run !== "active") arm(threadId);
      }
      await reap((id) => !live.has(id), "left by a Done node");
    },

    async close() {
      closed = true;
      unsubscribe();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
      await reap(() => true, "server stopping");
    },
  };
}
