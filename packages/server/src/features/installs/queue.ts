/**
 * FR-19 and FR-20: one install, update or uninstall per scope folder at a time, each with a
 * timeout. A second call for a busy folder is refused with `conflict` ("Another install is
 * running") instead of waiting, so a stuck install never queues more work behind it.
 *
 * The {@link Installer} contract takes no abort signal, so a timed-out call is reported as
 * `install_failed` at once but keeps its folder busy until it settles: nothing else writes to the
 * folder while it may still be writing.
 */
import { InstallError } from "./installer";

/** FR-20. */
export const INSTALL_TIMEOUT_MS = 5 * 60 * 1000;

export type ScopeQueue = {
  /** Run `work` while holding `key` (the scope's pi folder). */
  run<T>(key: string, work: () => Promise<T>): Promise<T>;
  /** Keys whose work has not settled yet. */
  busy(): ReadonlySet<string>;
};

/**
 * Settle with `promise`, or fail with `install_failed` after `ms`. The timer never keeps the
 * process alive.
 */
export function withTimeout<T>({ promise, ms }: { promise: Promise<T>; ms: number }): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      const minutes = Math.round(ms / 60_000);
      const after = minutes >= 1 ? `${minutes} minute${minutes === 1 ? "" : "s"}` : `${ms} ms`;
      reject(new InstallError({ code: "install_failed", message: `Timed out after ${after}` }));
    }, ms);
    timer.unref();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

export function createScopeQueue({
  timeoutMs = INSTALL_TIMEOUT_MS,
}: { timeoutMs?: number } = {}): ScopeQueue {
  const running = new Set<string>();
  return {
    run(key, work) {
      if (running.has(key)) {
        return Promise.reject(
          new InstallError({ code: "conflict", message: "Another install is running" }),
        );
      }
      running.add(key);
      const settled = work().finally(() => running.delete(key));
      return withTimeout({ promise: settled, ms: timeoutMs });
    },
    busy: () => new Set(running),
  };
}
