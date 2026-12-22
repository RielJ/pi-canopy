/**
 * The previews a server runs (`.pi/plans/preview-spec.md`): at most one live preview per (thread,
 * command), each with a port from the range that it holds until its processes are gone. The port
 * stays open across a Refresh, so the URL does too.
 *
 * Each launch of a command has its own `AbortController`. Whatever replaces or ends it aborts it,
 * and every step after an `await` checks that, so a Stop or Refresh in the middle of a start wins.
 */
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { type AddressInfo, createServer } from "node:net";
import { join } from "node:path";
import type { ThreadId } from "@pi-canopy/shared/keys";
import {
  PREVIEW_PORT_PLACEHOLDER,
  type PreviewCommand,
  type PreviewExit,
  type PreviewSource,
  type PreviewState,
  type PreviewView,
} from "@pi-canopy/shared/previews/preview";
import type { Logger } from "pino";
import type { PreviewLedger } from "./leftovers";
import {
  LogLines,
  type PreviewProcess,
  previewEnv,
  type ProcessExit,
  spawnPreview,
  STOP_GRACE_MS,
  waitForHttp,
} from "./preview-process";
import type { openPreviewProxy, PreviewProxy } from "./preview-proxy";
import type { PreviewSources } from "./preview-sources";
import { inRange, type PortRange, type TailscaleServe } from "./tailscale-serve";

/** Refused before anything ran: no free port, not running, or the server is stopping. */
export class PreviewRefused extends Error {}

export type PreviewTimes = {
  /** How long a command has to answer on its port. */
  readonly readyMs: number;
  /** A ready preview without a request for this long stops itself. */
  readonly idleMs: number;
  /** Between SIGTERM and SIGKILL. */
  readonly graceMs: number;
};

const DEFAULT_TIMES: PreviewTimes = {
  readyMs: 120_000,
  idleMs: 30 * 60_000,
  graceMs: STOP_GRACE_MS,
};

type Preview = {
  readonly id: string;
  readonly threadId: ThreadId;
  readonly entry: PreviewCommand;
  readonly port: number;
  readonly startedAt: number;
  readonly log: LogLines;
  state: PreviewState;
  source: PreviewSource | null;
  url: string | null;
  exit: PreviewExit | null;
  error: string | null;
  proxy: PreviewProxy | undefined;
  /** When it got ready or last served a request. */
  activeAt: number;
  /** The current launch of the command. */
  run: AbortController | undefined;
  /** Not known to be gone yet; more than one while a Refresh replaces the command. */
  readonly processes: Set<PreviewProcess>;
  /** Settles once the port is open and published. */
  opening: Promise<void>;
  /** Set when the preview stopped or failed; settles once its processes and port are gone. */
  ending: Promise<void> | undefined;
};

export interface PreviewManager {
  /** The live preview of `entry` when there is one. */
  start(threadId: ThreadId, entry: PreviewCommand): Promise<PreviewView>;
  /** Resolves once the process group is gone. Undefined: no such preview. */
  stop(previewId: string): Promise<PreviewView | undefined>;
  /** Restarts the command, in a scratch worktree moved to the newest commit. */
  refresh(previewId: string): PreviewView | undefined;
  /** Newest first. */
  list(threadId: ThreadId): PreviewView[];
  log(previewId: string): string[] | undefined;
  /** Ends the thread's previews that run in the node's own worktree, which is about to go. */
  leaveWorktree(threadId: ThreadId): Promise<void>;
  /** Ends and forgets the previews of a deleted thread. */
  forget(threadId: ThreadId): Promise<void>;
  sweepIdle(): Promise<void>;
  close(): Promise<void>;
}

export function createPreviewManager({
  sources,
  ledger,
  ports,
  openProxy,
  tailnet,
  times: givenTimes = {},
  log,
}: {
  sources: Pick<PreviewSources, "prepare">;
  ledger: PreviewLedger;
  ports: PortRange;
  openProxy: (
    input: Pick<Parameters<typeof openPreviewProxy>[0], "port" | "onRequest">,
  ) => Promise<PreviewProxy>;
  /** Null: previews are reachable on this machine only. */
  tailnet: { readonly host: string; readonly serve: TailscaleServe } | null;
  times?: Partial<PreviewTimes>;
  log: Pick<Logger, "warn">;
}): PreviewManager {
  const times = { ...DEFAULT_TIMES, ...givenTimes };
  const previews = new Map<string, Preview>();
  const reserved = new Set<number>();
  /** Starts that have not returned, by thread and name: a second caller gets the first's preview. */
  const starting = new Map<string, Promise<PreviewView>>();
  let closed = false;

  const ofThread = (threadId: ThreadId): Preview[] =>
    [...previews.values()].filter((each) => each.threadId === threadId);

  async function reservePort(): Promise<number> {
    for (let port = ports.from; port <= ports.to; port++) {
      if (reserved.has(port)) continue;
      reserved.add(port);
      if ((await tryPort(port)) !== undefined) return port;
      reserved.delete(port);
    }
    const count = ports.to - ports.from + 1;
    throw new PreviewRefused(`All ${count} preview ports are in use; stop one first`);
  }

  async function open(preview: Preview): Promise<void> {
    const { port } = preview;
    preview.proxy = await openProxy({
      port,
      onRequest: () => {
        preview.activeAt = Date.now();
      },
    });
    if (tailnet === null) return;
    ledger.set(port, { published: true });
    await tailnet.serve.publish(port);
    preview.url = `https://${tailnet.host}:${port}/`;
  }

  async function stopProcesses(preview: Preview): Promise<void> {
    await Promise.all(
      [...preview.processes].map(async (process) => {
        await process.stop(times.graceMs);
        preview.processes.delete(process);
      }),
    );
  }

  async function release(preview: Preview): Promise<void> {
    const { port } = preview;
    await preview.opening.catch(() => undefined);
    await stopProcesses(preview);
    await preview.proxy?.close();
    try {
      // `serve` was asked for even when `publish` failed: it may have failed after the port was on.
      await tailnet?.serve.unpublish(port);
      ledger.remove(port);
    } catch (error) {
      // The entry stays in the file, so the next boot tries again.
      ledger.set(port, { group: null });
      log.warn({ err: error, port }, "a preview port could not be turned off");
    }
    reserved.delete(port);
  }

  /** Ends a live preview. Resolves once it is gone, also when it had ended already. */
  function end(preview: Preview, state: "stopped" | "failed", reason: string): Promise<void> {
    if (preview.ending !== undefined) return preview.ending;
    preview.state = state;
    if (state === "failed") preview.error = reason;
    preview.log.push(`[pi-canopy] ${reason}`);
    preview.run?.abort();
    preview.proxy?.setTarget(null);
    preview.ending = release(preview).catch((error: unknown) => {
      log.warn({ err: error, port: preview.port }, "a preview did not end cleanly");
    });
    return preview.ending;
  }

  function onExit(preview: Preview, exit: ProcessExit): void {
    preview.exit = { code: exit.code, signal: exit.signal };
    if (exit.error !== undefined) void end(preview, "failed", `Could not start: ${exit.error}`);
    else if (exit.code === 0) void end(preview, "stopped", "The command ended");
    else if (exit.code !== null) void end(preview, "failed", `Exited with code ${exit.code}`);
    else void end(preview, "failed", `Ended by ${exit.signal ?? "a signal"}`);
  }

  function launch(preview: Preview): void {
    preview.run?.abort();
    const run = new AbortController();
    preview.run = run;
    preview.state = "preparing";
    preview.source = null;
    preview.proxy?.setTarget(null);
    runCommand(preview, run.signal).catch((error: unknown) => {
      if (!run.signal.aborted) void end(preview, "failed", messageOf(error));
    });
  }

  async function runCommand(preview: Preview, signal: AbortSignal): Promise<void> {
    await stopProcesses(preview);
    signal.throwIfAborted();
    const push = (line: string): void => preview.log.push(line);
    const { threadId, entry } = preview;
    const { cwd: root, source } = await sources.prepare({ threadId, signal, log: push });
    const cwd = join(root, entry.cwd ?? "");
    const found = await stat(cwd).catch(() => undefined);
    if (found?.isDirectory() !== true) throw new Error(`There is no folder ${entry.cwd ?? root}`);
    const appPort = await freeAppPort(ports);
    signal.throwIfAborted();

    preview.source = source;
    preview.state = "starting";
    const command = entry.command.replaceAll(PREVIEW_PORT_PLACEHOLDER, String(appPort));
    push(`[pi-canopy] ${command}`);
    const process = spawnPreview({
      command,
      cwd,
      env: previewEnv({ PORT: String(appPort), HOST: "127.0.0.1" }),
      onLine: push,
    });
    preview.processes.add(process);
    if (process.pid !== undefined) {
      ledger.set(preview.port, { group: { pid: process.pid, spawnedAt: Date.now() } });
    }
    void process.exited.then((exit) => {
      if (!signal.aborted) onExit(preview, exit);
    });

    const ready = await waitForHttp({
      port: appPort,
      timeoutMs: times.readyMs,
      exited: process.exited,
      signal,
    });
    if (signal.aborted) return;
    if (ready.kind === "timeout") {
      const seconds = Math.round(times.readyMs / 1000);
      throw new Error(
        `Nothing answered on port ${appPort} within ${seconds} s. Does the command use {port} or PORT?`,
      );
    }
    if (ready.kind === "ready") {
      preview.state = "ready";
      preview.activeAt = Date.now();
      preview.proxy?.setTarget(ready.address);
      push(`[pi-canopy] Ready on port ${appPort}`);
    }
  }

  async function startNew(threadId: ThreadId, entry: PreviewCommand): Promise<PreviewView> {
    const name = entry.name.toLowerCase();
    const last = ofThread(threadId).find((each) => each.entry.name.toLowerCase() === name);
    if (last !== undefined) {
      if (last.ending === undefined) return viewOf(last);
      await last.ending;
      previews.delete(last.id);
    }
    const port = await reservePort();
    if (closed) throw new PreviewRefused("The server is stopping");
    const preview: Preview = {
      id: randomUUID(),
      threadId,
      entry,
      port,
      startedAt: Date.now(),
      log: new LogLines(),
      state: "preparing",
      source: null,
      url: null,
      exit: null,
      error: null,
      proxy: undefined,
      activeAt: 0,
      run: undefined,
      processes: new Set(),
      opening: Promise.resolve(),
      ending: undefined,
    };
    preview.opening = open(preview);
    previews.set(preview.id, preview);
    try {
      await preview.opening;
      // It can have been stopped, or refreshed, while the port opened.
      if (preview.ending === undefined && preview.run === undefined) launch(preview);
    } catch (error) {
      await end(preview, "failed", `Could not open port ${port}: ${messageOf(error)}`);
    }
    return viewOf(preview);
  }

  return {
    start(threadId, entry) {
      const key = `${threadId}\n${entry.name.toLowerCase()}`;
      const pending = starting.get(key);
      if (pending !== undefined) return pending;
      const started = startNew(threadId, entry).finally(() => starting.delete(key));
      starting.set(key, started);
      return started;
    },

    async stop(previewId) {
      const preview = previews.get(previewId);
      if (preview === undefined) return undefined;
      await end(preview, "stopped", "Stopped");
      return viewOf(preview);
    },

    refresh(previewId) {
      const preview = previews.get(previewId);
      if (preview === undefined) return undefined;
      if (preview.ending !== undefined) {
        throw new PreviewRefused("This preview is not running; start it again");
      }
      preview.log.push("[pi-canopy] Refreshing");
      launch(preview);
      return viewOf(preview);
    },

    list: (threadId) =>
      ofThread(threadId)
        .toSorted((a, b) => b.startedAt - a.startedAt)
        .map(viewOf),

    log: (previewId) => previews.get(previewId)?.log.lines(),

    async leaveWorktree(threadId) {
      await Promise.all(
        ofThread(threadId)
          .filter((each) => each.source?.kind === "worktree")
          .map((each) => end(each, "stopped", "The node's worktree closed; start it again")),
      );
    },

    async forget(threadId) {
      await Promise.all(
        ofThread(threadId).map(async (each) => {
          await end(each, "stopped", "The thread was deleted");
          previews.delete(each.id);
        }),
      );
    },

    async sweepIdle() {
      const minutes = Math.round(times.idleMs / 60_000);
      await Promise.all(
        [...previews.values()]
          .filter((each) => each.state === "ready" && Date.now() - each.activeAt >= times.idleMs)
          .map((each) => end(each, "stopped", `Stopped after ${minutes} min without a request`)),
      );
    },

    async close() {
      closed = true;
      const endAll = () =>
        Promise.all([...previews.values()].map((each) => end(each, "stopped", "Server stopped")));
      await endAll();
      // A start that was past the check above when `closed` was set.
      await Promise.allSettled(starting.values());
      await endAll();
    },
  };
}

function viewOf(preview: Preview): PreviewView {
  const { id, threadId, entry, state, source, url, startedAt, exit, error } = preview;
  return {
    id,
    threadId,
    name: entry.name,
    command: entry.command,
    state,
    source,
    url,
    localUrl: `http://127.0.0.1:${preview.port}/`,
    startedAt,
    exit,
    error,
  };
}

/** The port when `127.0.0.1:<port>` can be bound, 0 for any free one; undefined when taken. */
function tryPort(port: number): Promise<number | undefined> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(undefined));
    probe.listen({ port, host: "127.0.0.1", exclusive: true }, () => {
      const address: AddressInfo | string | null = probe.address();
      probe.close(() => resolve(typeof address === "object" ? address?.port : undefined));
    });
  });
}

/** A free port for the app, never one that a preview's proxy may want. */
async function freeAppPort(ports: PortRange): Promise<number> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const port = await tryPort(0);
    if (port !== undefined && !inRange(port, ports)) return port;
  }
  throw new Error("There is no free port for the app");
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
