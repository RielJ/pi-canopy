/**
 * Per-run, per-thread snapshots, and the run participant seam that ends them.
 *
 * A section that must render the same bytes for every request of a run (context-economy-port
 * skill: byte stability) takes its value once, at the run's first use, and reuses it until the
 * run ends. {@link createRunSnapshots} is that module: one promise per thread, built at first
 * use, dropped at run end, and dropped when the build rejects so the next use tries again.
 *
 * Durable runs `afterRun` only for runs that finish; a failed or aborted run skips it. So the runs
 * module calls every {@link RunParticipant}'s `runEnded` after every run end, failed and aborted
 * included (F15, F58).
 */
import type { Extension } from "@earendil-works/pi-durable";

/**
 * A feature's extension that every conversation selects, plus its run-end hook. The runs module
 * installs `extension` and calls `runEnded` after every run of the thread, whatever its outcome.
 */
export type RunParticipant = {
  readonly extension: Extension;
  /** Drops the thread's per-run state. Called after every run end, failed and aborted ones too. */
  runEnded(threadId: string): void;
};

export type RunSnapshots<T> = {
  /** The thread's snapshot for this run: `take()` at the first use in the run, reused after. */
  get(threadId: string, take: () => Promise<T>): Promise<T>;
  /** Ends the thread's run: its next `get` takes a new snapshot. */
  runEnded(threadId: string): void;
};

export function createRunSnapshots<T>(): RunSnapshots<T> {
  const snapshots = new Map<string, Promise<T>>();
  return {
    get(threadId, take) {
      const held = snapshots.get(threadId);
      if (held !== undefined) return held;
      const taken = take();
      snapshots.set(threadId, taken);
      // A rejected take is not kept, so the next use retries. Only this take is dropped: the run
      // may have ended and a new run taken its own snapshot in the meantime.
      taken.catch(() => {
        if (snapshots.get(threadId) === taken) snapshots.delete(threadId);
      });
      return taken;
    },
    runEnded(threadId) {
      snapshots.delete(threadId);
    },
  };
}
