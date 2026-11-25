/**
 * The restart half of the process lifecycle (install spec FR-29). `runServer` owns the one
 * graceful shutdown (`closeWithGrace` → `server.close()`); a restart reuses it and only changes
 * the exit code to {@link RESTART_EXIT_CODE}, which the `just` recipes treat as "start me again".
 *
 * A restart first waits for the tool calls in flight (`draining`): the shutdown would cut a `bash`,
 * `write` or `edit` halfway, and Pi Durable cannot replay those (`replay: "unsafe"`). Model streams
 * are not waited for; Durable resumes them after the restart.
 *
 * Counting point: the `beforeTool` / `afterTool` hooks of {@link RestartTrigger.toolHooks}, which
 * the restart feature installs as an extension every conversation selects. `beforeTool` counts a
 * call synchronously, before Durable records its intent; `afterTool` runs on every result the tool
 * task writes (executed, blocked, invalid, aborted), so it uncounts it. While draining, a new
 * top-level call does not start: `beforeTool` parks it (`sleep`) before its intent. Durable wakes a
 * call parked at its gates on every open, so after the restart it runs `beforeTool` again in the
 * new process and goes ahead. A call that passed the gate is counted before the hook returns, so
 * once the count is 0 no counted tool can start: there is no window between the check and the
 * shutdown. Nested calls (`call.parent`, made by a running tool) are not parked, or their parent
 * would wait on them forever; they are counted like any other.
 *
 * Not counted: a tool that parked itself and is woken, and an unsafe tool's recovery after a crash;
 * neither runs `beforeTool`. No pi-canopy tool parks itself.
 *
 * Order: `request()` → `draining` (at most `waitMs`) → the attached shutdown (closeWithGrace's
 * `close`) → `shuttingDown()` → `server.close()` → `afterClose()` exits 75. A signal shutdown
 * calls `shuttingDown()` first, so a restart requested after it is a no-op and the process exits
 * as closeWithGrace decides; one that arrives while draining ends the wait.
 */
import type { ConversationId, TaskId, ToolHooks } from "@earendil-works/pi-durable";
import { RESTART_EXIT_CODE } from "@pi-canopy/shared/installs/install";
import type { Logger } from "pino";

/** How long a restart waits for tool calls before it cuts them: 10 minutes. */
export const DEFAULT_RESTART_WAIT_MS = 10 * 60_000;
/** The env var that overrides {@link DEFAULT_RESTART_WAIT_MS}, in milliseconds. */
export const RESTART_WAIT_ENV = "PI_CANOPY_RESTART_WAIT_MS";
/** How often a pending restart logs how many tool calls it waits for. */
const PENDING_LOG_MS = 60_000;
/** How long a call parked by a pending restart sleeps before its gate checks again. */
const PARK_MS = 30_000;

/** A tool call in flight, as the pending and cut-off logs name it. */
export type RunningTool = {
  readonly name: string;
  readonly callId: string;
  readonly conversationId: ConversationId;
  /** Epoch ms when `beforeTool` let it through. */
  readonly startedAt: number;
};

export type RestartTrigger = {
  /**
   * Starts a restart: waits for the tool calls in flight, then runs the attached shutdown once
   * (now, or as soon as it is attached). False when a restart or shutdown already started;
   * nothing happens then.
   */
  readonly request: () => boolean;
  /** Whether the shutdown is a restart (and so the process will exit with 75). */
  readonly requested: () => boolean;
  /** Connects the graceful shutdown. Runs it at once if a restart is already due. */
  readonly attach: (shutdown: () => void) => void;
  /** Called first in the shutdown handler: from here on `request()` is a no-op. */
  readonly shuttingDown: () => void;
  /** Called last in the shutdown handler, after `server.close()`: exits 75 if restarting. */
  readonly afterClose: () => void;
  /** The tool calls in flight. */
  readonly running: () => readonly RunningTool[];
  /** The counting hooks; the restart feature installs them in an extension. */
  readonly toolHooks: Pick<ToolHooks, "beforeTool" | "afterTool">;
};

type State = "idle" | "draining" | "restart" | "stop";

/** `$PI_CANOPY_RESTART_WAIT_MS`, or the default when unset or not a non-negative number. */
export function restartWaitMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env[RESTART_WAIT_ENV];
  const value = raw === undefined || raw === "" ? Number.NaN : Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : DEFAULT_RESTART_WAIT_MS;
}

export function createRestartTrigger({
  exit = (code) => process.exit(code),
  waitMs = restartWaitMs(),
  log,
  now = Date.now,
}: {
  /** Default: `process.exit`. Tests pass a recorder. */
  exit?: (code: number) => void;
  /** The longest a restart waits for tool calls. Default: {@link restartWaitMs}. */
  waitMs?: number;
  /** For the pending and cut-off messages. Default: none. */
  log?: Pick<Logger, "info" | "warn">;
  now?: () => number;
} = {}): RestartTrigger {
  let state: State = "idle";
  let shutdown: (() => void) | undefined;
  const inFlight = new Map<TaskId, RunningTool>();
  const timers: ReturnType<typeof setTimeout>[] = [];

  function clearTimers(): void {
    for (const timer of timers.splice(0)) clearTimeout(timer);
  }

  function restartNow(): void {
    clearTimers();
    state = "restart";
    shutdown?.();
  }

  function logPending(): void {
    log?.info(
      { tools: [...inFlight.values()] },
      `restart pending: ${inFlight.size} tool calls running`,
    );
  }

  function capReached(): void {
    if (state !== "draining") return;
    const cut = [...inFlight.values()].map((tool) => ({
      ...tool,
      runningMs: now() - tool.startedAt,
    }));
    log?.warn({ tools: cut, waitMs }, `restart wait over: cutting ${cut.length} tool calls`);
    restartNow();
  }

  const running = (): readonly RunningTool[] => [...inFlight.values()];

  return {
    request() {
      if (state !== "idle") return false;
      if (inFlight.size === 0) {
        restartNow();
        return true;
      }
      state = "draining";
      logPending();
      const pending = setInterval(logPending, PENDING_LOG_MS);
      const cap = setTimeout(capReached, waitMs);
      // Neither keeps the process alive on its own: a signal shutdown may still end it.
      pending.unref();
      cap.unref();
      timers.push(pending, cap);
      return true;
    },
    requested: () => state === "restart",
    attach(next) {
      shutdown = next;
      if (state === "restart") next();
    },
    shuttingDown() {
      if (state === "idle" || state === "draining") {
        clearTimers();
        state = "stop";
      }
    },
    afterClose() {
      if (state === "restart") exit(RESTART_EXIT_CODE);
    },
    running,
    toolHooks: {
      beforeTool(call, api) {
        if (state === "draining" && call.parent === undefined) {
          return { sleep: { until: api.now() + PARK_MS } };
        }
        inFlight.set(api.taskId, {
          name: call.name,
          callId: call.id,
          conversationId: api.conversationId,
          startedAt: now(),
        });
        return undefined;
      },
      afterTool(_call, _result, api) {
        if (inFlight.delete(api.taskId) && state === "draining" && inFlight.size === 0) {
          log?.info("restart pending: no tool calls running, restarting");
          restartNow();
        }
        return undefined;
      },
    },
  };
}
