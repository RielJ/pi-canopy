/**
 * Host process entry. The server starts it detached, in its own process group:
 *
 *   bun packages/host/src/app/main.ts --id <id> --class <tree|interactive> --data-dir <dir>
 *     [--release <releaseDir|bundled>] [--code <id>] [--orphan-check-ms <ms>]
 *     [--server-away-ms <ms>]
 *
 * `--release` is the server's pick (a snapshot under `<dataDir>/pi-runtime/`); without it the
 * host resolves the user's installed release itself. `--code` names the code this host runs, for
 * its record (`host-code.ts`).
 *
 * It sanitizes the environment, loads pi, serves `<dataDir>/hosts/<id>.sock`, writes
 * `<dataDir>/hosts/<id>.json` and cleans both up on SIGTERM, SIGINT or `host.shutdown`, or when no
 * server needs it any more (`orphan-watch.ts`; tests shorten its times with the last two options).
 *
 * Everything past the env step is imported dynamically: the SDK and the user's extensions read
 * the environment when they load, so nothing may load before `sanitizeHostEnv` runs.
 */
import { parseArgs } from "node:util";
import type { HostRecord } from "@/features/protocol/host-record";
import { BUNDLED_PI_VERSION, HOST_PROTOCOL_VERSION } from "@/features/protocol/versions";
import { sanitizeHostEnv } from "./host-env";

/** How long a graceful stop waits for sessions to abort and dispose before it exits anyway. */
const GRACEFUL_CLOSE_MS = 10_000;

const removedEnv = sanitizeHostEnv(process.env);

const { values } = parseArgs({
  options: {
    id: { type: "string" },
    class: { type: "string" },
    "data-dir": { type: "string" },
    release: { type: "string" },
    code: { type: "string" },
    "orphan-check-ms": { type: "string" },
    "server-away-ms": { type: "string" },
  },
  strict: true,
});

await main({
  id: values.id,
  hostClass: values.class,
  dataDir: values["data-dir"],
  release: values.release,
  code: values.code,
  orphanCheckMs: milliseconds(values["orphan-check-ms"]),
  serverAwayMs: milliseconds(values["server-away-ms"]),
});

function milliseconds(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const ms = Number(value);
  if (!Number.isInteger(ms) || ms <= 0) throw new Error(`not a time in ms: ${value}`);
  return ms;
}

async function main(args: {
  id?: string;
  hostClass?: string;
  dataDir?: string;
  release?: string;
  code?: string;
  orphanCheckMs?: number;
  serverAwayMs?: number;
}): Promise<void> {
  const [
    { execFileSync },
    { mkdirSync, renameSync, rmSync, writeFileSync },
    { join },
    { HostClass },
    { HostId, HostRecord, hostRecordPath, hostSocketPath, hostsDir },
    { describeLoadedSdk, loadSdk },
    { defaultAgentDir, releaseFromDir, resolveRelease },
    { SessionRegistry },
    { startHostServer },
    { watchForOrphan },
  ] = await Promise.all([
    import("node:child_process"),
    import("node:fs"),
    import("node:path"),
    import("@/features/protocol/messages"),
    import("@/features/protocol/host-record"),
    import("@/features/sdk/load-sdk"),
    import("@/features/protocol/release"),
    import("@/features/sessions/session-registry"),
    import("./host-server"),
    import("./orphan-watch"),
  ]);

  const hostId = HostId.parse(args.id);
  const hostClass = HostClass.parse(args.hostClass);
  if (!args.dataDir) throw new Error("--data-dir is required");
  const dataDir = args.dataDir;
  // stderr goes to `<dataDir>/logs/host-<id>.log`; the server sets that up when it spawns the host.
  const log = (line: string) => process.stderr.write(`[host ${hostId}] ${line}\n`);
  if (removedEnv.length > 0) log(`removed env: ${removedEnv.join(" ")}`);

  const agentDir = defaultAgentDir();
  const release =
    args.release === undefined
      ? resolveRelease(agentDir)
      : args.release === "bundled"
        ? {
            source: "bundled" as const,
            version: BUNDLED_PI_VERSION,
            reason: "chosen" as const,
            note: `canopy chose the bundled pi ${BUNDLED_PI_VERSION}.`,
          }
        : releaseFromDir(args.release);
  const loaded = await loadSdk(release);
  log(`pi ${describeLoadedSdk(loaded)}; shell cleanup ${loaded.shellCleanup}`);
  const modelRuntime = await loaded.sdk.ModelRuntime.create({
    authPath: join(agentDir, "auth.json"),
    modelsPath: join(agentDir, "models.json"),
  });

  mkdirSync(hostsDir(dataDir), { recursive: true });
  const socketPath = hostSocketPath(dataDir, hostId);
  const recordPath = hostRecordPath(dataDir, hostId);
  const writeRecord = (record: HostRecord) => {
    const tmp = `${recordPath}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(HostRecord.parse(record), null, 2)}\n`);
    renameSync(tmp, recordPath);
  };

  let stopping = false;
  const stop = async (graceful: boolean) => {
    if (stopping) return;
    stopping = true;
    log(`stopping (${graceful ? "graceful" : "forced"})`);
    if (graceful) {
      const closed = server.registry.closeAll().then(
        () => "closed",
        (error: unknown) => `close failed: ${String(error)}`,
      );
      const timeout = new Promise<string>((resolve) =>
        setTimeout(() => resolve("timed out"), GRACEFUL_CLOSE_MS).unref(),
      );
      log(`sessions ${await Promise.race([closed, timeout])}`);
    }
    loaded.killDetachedChildren();
    await server.close();
    rmSync(recordPath, { force: true });
    process.exit(0);
  };

  const server = await startHostServer({
    hostId,
    hostClass,
    socketPath,
    pi: {
      version: loaded.release.version,
      source: loaded.release.source,
      ...(loaded.release.source === "bundled" ? { note: loaded.release.note } : {}),
      extensionCachePatched: loaded.patched,
    },
    createRegistry: (sinks) =>
      new SessionRegistry({ sdk: loaded.sdk, agentDir, hostClass, modelRuntime, ...sinks }),
    onDrain: () => writeRecord({ ...record, state: "draining" }),
    onShutdown: (graceful) => void stop(graceful),
  });

  const record: HostRecord = {
    hostId,
    hostClass,
    protocolVersion: HOST_PROTOCOL_VERSION,
    ...(args.code === undefined ? {} : { code: args.code }),
    pid: process.pid,
    pgid: processGroupOf(process.pid),
    socket: socketPath,
    pi: {
      version: loaded.release.version,
      source: loaded.release.source,
      ...(loaded.release.source === "installed" ? { releaseDir: loaded.release.releaseDir } : {}),
    },
    state: "running",
    startedAt: new Date().toISOString(),
  };
  writeRecord(record);
  log(`listening on ${socketPath}`);

  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => void stop(true));
  }
  watchForOrphan({
    dataDir,
    awaySince: () => server.awaySince,
    isBusy: () => server.registry.busy,
    onOrphaned: () => void stop(true),
    log,
    ...(args.orphanCheckMs === undefined ? {} : { checkMs: args.orphanCheckMs }),
    ...(args.serverAwayMs === undefined ? {} : { awayMs: args.serverAwayMs }),
  });
  // One misbehaving extension must not take down every session on the host.
  process.on("uncaughtException", (error) => log(`uncaught: ${error.stack ?? String(error)}`));
  process.on("unhandledRejection", (reason) => log(`unhandled rejection: ${String(reason)}`));

  function processGroupOf(pid: number): number {
    const out = execFileSync("ps", ["-o", "pgid=", "-p", String(pid)], { encoding: "utf8" });
    const pgid = Number.parseInt(out.trim(), 10);
    if (!Number.isInteger(pgid) || pgid <= 0)
      throw new Error(`ps printed no pgid for ${pid}: ${out}`);
    return pgid;
  }
}
