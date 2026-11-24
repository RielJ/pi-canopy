/**
 * The restart half of the process lifecycle (install spec FR-29). `runServer` owns the one
 * graceful shutdown (`closeWithGrace` → `server.close()`); a restart reuses it and only changes
 * the exit code to {@link RESTART_EXIT_CODE}, which the `just` recipes treat as "start me again".
 *
 * Order: `request()` → the attached shutdown (closeWithGrace's `close`) → `shuttingDown()` →
 * `server.close()` → `afterClose()` exits 75. A signal shutdown calls `shuttingDown()` first, so
 * a restart requested after it is a no-op and the process exits as closeWithGrace decides.
 */
import { RESTART_EXIT_CODE } from "@pi-canopy/shared/installs/install";

export type RestartTrigger = {
  /**
   * Starts a restart: runs the attached shutdown once, now or as soon as it is attached. False
   * when a restart or shutdown already started; nothing happens then.
   */
  readonly request: () => boolean;
  /** Whether a restart was requested (and so the process will exit with 75). */
  readonly requested: () => boolean;
  /** Connects the graceful shutdown. Runs it at once if a restart is already pending. */
  readonly attach: (shutdown: () => void) => void;
  /** Called first in the shutdown handler: from here on `request()` is a no-op. */
  readonly shuttingDown: () => void;
  /** Called last in the shutdown handler, after `server.close()`: exits 75 if restarting. */
  readonly afterClose: () => void;
};

type State = "idle" | "restart" | "stop";

export function createRestartTrigger({
  exit = (code) => process.exit(code),
}: {
  /** Default: `process.exit`. Tests pass a recorder. */
  exit?: (code: number) => void;
} = {}): RestartTrigger {
  let state: State = "idle";
  let shutdown: (() => void) | undefined;
  return {
    request() {
      if (state !== "idle") return false;
      state = "restart";
      shutdown?.();
      return true;
    },
    requested: () => state === "restart",
    attach(next) {
      shutdown = next;
      if (state === "restart") next();
    },
    shuttingDown() {
      if (state === "idle") state = "stop";
    },
    afterClose() {
      if (state === "restart") exit(RESTART_EXIT_CODE);
    },
  };
}
