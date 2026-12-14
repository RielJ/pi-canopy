/**
 * The previews a server runs (`.pi/plans/preview-spec.md`): one per (thread, command), each with a
 * proxy port from a fixed range, a source to run in, and a command process.
 *
 * - The source (`PreviewSources`) and the published proxy (`PreviewGateway`) are injected: the
 *   manager only orders the steps and keeps the state.
 * - A preview holds its proxy port from start until it is `stopped` or `failed`. The gateway stays
 *   open across a Refresh, so the URL survives a restart.
 * - Every async step checks that its run is still the preview's current run, so a Stop or a
 *   Refresh in the middle of a start wins.
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { createServer } from "node:net";
import getPort from "get-port";
import {
  previewCommandFor,
  type PreviewCommand,
  type PreviewSource,
  type PreviewState,
  type PreviewView,
} from "@pi-canopy/shared/previews/preview";
import { scrubbedEnv } from "@/lib/git/scrubbed-env";
import { PREVIEW_PORTS } from "./leftovers";
import {
  LogLines,
  type PreviewExit,
  type PreviewProcess,
  spawnPreview,
  waitForHttp,
} from "./preview-process";

/** Where a preview's command runs. */
export type PreparedSource = { readonly cwd: string; readonly source: PreviewSource };

export type PreviewSources = {
  /** Readies the thread's code (a worktree, maybe an install). Throws with a one-line reason. */
  prepare(input: {
    threadId: string;
    signal: AbortSignal;
    log: (line: string) => void;
  }): Promise<PreparedSource>;
  /** Commits the thread's target gained past `commit`, for the Refresh hint; 0 when unknown. */
  behind?(input: { threadId: string; commit: string }): Promise<number>;
};

/** One opened proxy port. */
export type GatewayHandle = {
  /** The tailnet URL, or null when the port is not published. */
  readonly url: string | null;
  /** Where requests go; null while the command is not running yet. */
  setTarget(appPort: number | null): void;
  close(): Promise<void>;
};

export type PreviewGateway = {
  open(input: { proxyPort: number; onRequest: () => void }): Promise<GatewayHandle>;
};

/** A start refused before anything ran; the route turns `kind` into a status. */
export class PreviewRefused extends Error {
  constructor(
    readonly kind: "ports_full" | "not_found",
    message: string,
  ) {
    super(message);
  }
}

type Run = {
  readonly abort: AbortController;
  process?: PreviewProcess;
};

type Preview = {
  readonly id: string;
  readonly threadId: string;
  readonly entry: PreviewCommand;
  readonly proxyPort: number;
  readonly startedAt: number;
  readonly log: LogLines;
  state: PreviewState;
  source: PreviewSource | null;
  gateway: GatewayHandle | undefined;
  url: string | null;
  readyAt: number | null;
  lastRequestAt: number | null;
  exit: PreviewExit | null;
  error: string | null;
  run: Run | null;
};

export type PreviewManager = {
  /** Starts `entry` for the thread, or returns the preview that is already live. */
  start(threadId: string, entry: PreviewCommand): Promise<PreviewView>;
  stop(previewId: string): Promise<PreviewView | undefined>;
  /** Prepares the source again (a scratch worktree moves to the newest commit) and restarts. */
  refresh(previewId: string): Promise<PreviewView | undefined>;
  get(previewId: string): PreviewView | undefined;
  /** The thread's previews, newest first. */
  list(threadId: string): PreviewView[];
  log(previewId: string): string[] | undefined;
  /** Stops ready previews that served no request for the idle time. */
  sweepIdle(): Promise<void>;
  /** Stops every preview. */
  close(): Promise<void>;
};

const LIVE: ReadonlySet<PreviewState> = new Set(["preparing", "starting", "ready"]);

export function createPreviewManager({
  sources,
  gateway,
  ports = PREVIEW_PORTS,
  readyTimeoutMs = 120_000,
  idleMs = 30 * 60_000,
  stopGraceMs = 5000,
  processEnv = () => ({}),
  now = Date.now,
}: {
  sources: PreviewSources;
  gateway: PreviewGateway;
  ports?: { from: number; to: number };
  readyTimeoutMs?: number;
  idleMs?: number;
  stopGraceMs?: number;
  /** Extra environment for a thread's command, e.g. the tag that finds leftovers after a crash. */
  processEnv?: (threadId: string) => Record<string, string>;
  now?: () => number;
}): PreviewManager {
  const previews = new Map<string, Preview>();
  const reserved = new Set<number>();
  const portCount = ports.to - ports.from + 1;

  const keyOf = (threadId: string, name: string) => `${threadId}\0${name.toLowerCase()}`;
  const byKey = (threadId: string, name: string) =>
    [...previews.values()].find(
      (each) => keyOf(each.threadId, each.entry.name) === keyOf(threadId, name),
    );

  async function reservePort(): Promise<number> {
    // A listen probe, not get-port: get-port locks each port it returns for 15 s, so a port a
    // stopped preview just freed would look taken.
    for (let port = ports.from; port <= ports.to; port++) {
      if (reserved.has(port)) continue;
      reserved.add(port);
      if (await canListen(port)) return port;
      reserved.delete(port);
    }
    throw new PreviewRefused(
      "ports_full",
      `All ${portCount} preview ports are in use; stop one first`,
    );
  }

  function view(preview: Preview): PreviewView {
    return {
      id: preview.id,
      threadId: preview.threadId,
      name: preview.entry.name,
      command: preview.entry.command,
      state: preview.state,
      source: preview.source,
      url: preview.url,
      localUrl: `http://127.0.0.1:${preview.proxyPort}/`,
      startedAt: preview.startedAt,
      lastRequestAt: preview.lastRequestAt,
      exit: preview.exit === null ? null : { code: preview.exit.code, signal: preview.exit.signal },
      error: preview.error,
    };
  }

  /** Frees the gateway and the port of a preview that is no longer live. Idempotent. */
  async function release(preview: Preview): Promise<void> {
    const handle = preview.gateway;
    preview.gateway = undefined;
    if (handle !== undefined) {
      try {
        await handle.close();
      } catch (err) {
        preview.log.push(`[pi-canopy] Closing the proxy failed: ${messageOf(err)}`);
      }
    }
    reserved.delete(preview.proxyPort);
  }

  async function fail(preview: Preview, error: string): Promise<void> {
    preview.state = "failed";
    preview.error = error;
    preview.log.push(`[pi-canopy] ${error}`);
    const process = preview.run?.process;
    preview.run = null;
    await process?.stop(stopGraceMs);
    await release(preview);
  }

  function exited(preview: Preview, run: Run, exit: PreviewExit): void {
    if (preview.run !== run) return;
    preview.exit = exit;
    preview.run = null;
    preview.gateway?.setTarget(null);
    if (exit.error !== undefined) {
      preview.state = "failed";
      preview.error = `Could not start: ${exit.error}`;
    } else if (exit.code === 0) {
      preview.state = "stopped";
    } else {
      preview.state = "failed";
      preview.error =
        exit.code === null
          ? `Ended by ${exit.signal ?? "a signal"}`
          : `Exited with code ${exit.code}`;
    }
    preview.log.push(`[pi-canopy] ${preview.error ?? "The command ended"}`);
    // The shell is gone; a server it left in the group is stopped too.
    void run.process?.stop(stopGraceMs).then(() => release(preview));
  }

  /**
   * Starts the command of a live preview, replacing the run it has. The new run claims the
   * preview before the first await, and whoever replaces a run stops it: two calls that overlap
   * (a refresh during a start, two refreshes) leave one process, never one nobody owns.
   */
  function launch(preview: Preview): void {
    const previous = preview.run;
    const run: Run = { abort: new AbortController() };
    preview.run = run;
    preview.state = "preparing";
    preview.source = null;
    preview.readyAt = null;
    preview.exit = null;
    preview.error = null;
    preview.gateway?.setTarget(null);
    previous?.abort.abort();
    void (async () => {
      await previous?.process?.stop(stopGraceMs);
      // Stopped or replaced while the old process ended.
      if (preview.run !== run) return;
      await runCommand(preview, run);
    })().catch(async (err: unknown) => {
      if (preview.run === run) await fail(preview, messageOf(err));
    });
  }

  async function runCommand(preview: Preview, run: Run): Promise<void> {
    let prepared: PreparedSource;
    try {
      prepared = await sources.prepare({
        threadId: preview.threadId,
        signal: run.abort.signal,
        log: (line) => preview.log.push(line),
      });
    } catch (err) {
      if (preview.run === run) await fail(preview, messageOf(err));
      return;
    }
    if (preview.run !== run) return;
    preview.source = prepared.source;
    const appPort = await getPort({ exclude: [...reserved] });
    if (preview.run !== run) return;
    const command = previewCommandFor(preview.entry.command, appPort);
    const cwd =
      preview.entry.cwd === undefined || preview.entry.cwd === ""
        ? prepared.cwd
        : join(prepared.cwd, preview.entry.cwd);
    preview.state = "starting";
    preview.log.push(`[pi-canopy] ${command}`);
    const process = spawnPreview({
      command,
      cwd,
      env: {
        ...scrubbedEnv(),
        ...processEnv(preview.threadId),
        PORT: String(appPort),
        HOST: "127.0.0.1",
      },
      onLine: (line) => preview.log.push(line),
    });
    run.process = process;
    void process.exited.then((exit) => exited(preview, run, exit));
    preview.gateway?.setTarget(appPort);
    const ready = await waitForHttp({
      port: appPort,
      timeoutMs: readyTimeoutMs,
      exited: process.exited,
      signal: run.abort.signal,
    });
    if (preview.run !== run) return;
    if (ready === "ready") {
      preview.state = "ready";
      preview.readyAt = now();
      preview.log.push(`[pi-canopy] Ready on port ${appPort}`);
    } else if (ready === "timeout") {
      await fail(
        preview,
        `Nothing answered on port ${appPort} within ${Math.round(readyTimeoutMs / 1000)} s. Does the command use {port} or PORT?`,
      );
    }
  }

  async function stop(preview: Preview, why?: string): Promise<void> {
    if (!LIVE.has(preview.state)) return;
    preview.state = "stopped";
    if (why !== undefined) preview.log.push(`[pi-canopy] ${why}`);
    const run = preview.run;
    preview.run = null;
    run?.abort.abort();
    await run?.process?.stop(stopGraceMs);
    await release(preview);
  }

  const starting = new Map<string, Promise<PreviewView>>();

  async function startOne(threadId: string, entry: PreviewCommand): Promise<PreviewView> {
    const existing = byKey(threadId, entry.name);
    if (existing !== undefined && LIVE.has(existing.state)) return view(existing);
    if (existing !== undefined) previews.delete(existing.id);
    const proxyPort = await reservePort();
    const preview: Preview = {
      id: randomUUID(),
      threadId,
      entry,
      proxyPort,
      startedAt: now(),
      log: new LogLines(),
      state: "preparing",
      source: null,
      gateway: undefined,
      url: null,
      readyAt: null,
      lastRequestAt: null,
      exit: null,
      error: null,
      run: null,
    };
    previews.set(preview.id, preview);
    try {
      preview.gateway = await gateway.open({
        proxyPort,
        onRequest: () => {
          preview.lastRequestAt = now();
        },
      });
      preview.url = preview.gateway.url;
    } catch (err) {
      await fail(preview, `Could not open the preview port ${proxyPort}: ${messageOf(err)}`);
      return view(preview);
    }
    // Stopped while the port opened: `stop` saw no gateway yet, so it is closed here.
    if (!LIVE.has(preview.state)) {
      await release(preview);
      return view(preview);
    }
    // A refresh may have started the command already.
    if (preview.run === null) launch(preview);
    return view(preview);
  }

  return {
    start(threadId, entry) {
      // One start per thread and name at a time: the second caller gets the first one's preview
      // instead of reserving a second port and starting a second process.
      const key = `${threadId}\n${entry.name}`;
      const pending = starting.get(key);
      if (pending !== undefined) return pending;
      const started = startOne(threadId, entry).finally(() => starting.delete(key));
      starting.set(key, started);
      return started;
    },

    async stop(previewId) {
      const preview = previews.get(previewId);
      if (preview === undefined) return undefined;
      await stop(preview, "Stopped");
      return view(preview);
    },

    async refresh(previewId) {
      const preview = previews.get(previewId);
      if (preview === undefined) return undefined;
      if (!LIVE.has(preview.state)) {
        throw new PreviewRefused("not_found", "This preview is not running; start it again");
      }
      preview.log.push("[pi-canopy] Refreshing");
      launch(preview);
      return view(preview);
    },

    get(previewId) {
      const preview = previews.get(previewId);
      return preview === undefined ? undefined : view(preview);
    },

    list(threadId) {
      return [...previews.values()]
        .filter((each) => each.threadId === threadId)
        .sort((a, b) => b.startedAt - a.startedAt)
        .map(view);
    },

    log(previewId) {
      return previews.get(previewId)?.log.lines();
    },

    async sweepIdle() {
      const at = now();
      await Promise.all(
        [...previews.values()].map((preview) => {
          if (preview.state !== "ready" || preview.readyAt === null) return undefined;
          const since = Math.max(preview.readyAt, preview.lastRequestAt ?? 0);
          if (at - since < idleMs) return undefined;
          return stop(
            preview,
            `Stopped after ${Math.round(idleMs / 60_000)} min without a request`,
          );
        }),
      );
    },

    async close() {
      await Promise.all([...previews.values()].map((preview) => stop(preview, "Server stopped")));
    },
  };
}

/** True when nothing listens on `127.0.0.1:port`, where the preview proxy binds. */
function canListen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createServer();
    probe.once("error", () => resolve(false));
    probe.listen({ port, host: "127.0.0.1", exclusive: true }, () => {
      probe.close(() => resolve(true));
    });
  });
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
