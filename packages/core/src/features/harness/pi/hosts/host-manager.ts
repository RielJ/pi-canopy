/**
 * Owns the host processes (option1-rewrite.md, "Processes"). Hosts outlive the server: on start
 * the manager reattaches to the live ones and clears the files of dead ones. It places sessions on
 * hosts by class (one `interactive` host; `tree` hosts of up to 8 sessions), pins each host to the
 * release snapshot it started with, and drains hosts on an older release when `pi update` changes
 * `current-version` (SP10).
 */
import { randomBytes } from "node:crypto";
import { type FSWatcher, watch } from "node:fs";
import { join } from "node:path";
import type { HostRecord } from "@pi-canopy/host/protocol/host-record";
import type { HostClass } from "@pi-canopy/host/protocol/messages";
import {
  defaultAgentDir,
  type ReleaseChoice,
  resolveRelease,
} from "@pi-canopy/host/protocol/release";
import type { Logger } from "pino";
import { createKeyedLock } from "@/lib/keyed-lock";
import { type HostConnection, HostClient, HostProtocolMismatch } from "./host-client";
import { pruneSnapshots, snapshotRelease } from "./release-snapshot";
import { isHostAlive, readHostRecords, removeHostFiles, spawnHost, stopHost } from "./supervisor";

export type HostLostReason =
  /** The host process is gone (crash, kill, OOM). Its sessions need recovery from their files. */
  | "exited"
  /** The socket closed while the process lives on; the next `start` reattaches. */
  | "disconnected";

export interface HostManagerOptions {
  dataDir: string;
  logsDir: string;
  log: Pick<Logger, "info" | "warn" | "error">;
  /** Registers the server's handlers for host requests and notifications on a new connection. */
  bind: (connection: HostConnection, record: HostRecord) => void;
  /** A host went away without being asked to (see `HostLostReason`). */
  onHostLost?: (record: HostRecord, reason: HostLostReason, sessionKeys: string[]) => void;
  /** pi's agent dir; default `PI_CODING_AGENT_DIR` or `~/.pi/agent`. */
  agentDir?: string;
  /** The environment hosts start from; default `process.env`. Hosts sanitize it themselves. */
  env?: NodeJS.ProcessEnv;
  /** Sessions per `tree` host. Default 8. */
  treeCapacity?: number;
  /** Tests: pick the release without reading `agentDir`. */
  resolveRelease?: () => ReleaseChoice;
}

/** Where new hosts load pi from: a snapshot folder, or the SDK the host package ships. */
type Target = {
  choice: ReleaseChoice;
  release: string;
  releaseDir: string | undefined;
  label: string;
};

export class HostManager {
  private readonly hosts = new Map<string, HostClient>();
  /** Hosts this manager closed on purpose; their socket close is not a loss. */
  private readonly closing = new Set<string>();
  private readonly lock = createKeyedLock();
  private target: Target | undefined;
  private watcher: FSWatcher | undefined;

  constructor(private readonly options: HostManagerOptions) {}

  /** Reattach to live hosts, clear dead ones, pick the current release and drain older hosts. */
  async start(): Promise<void> {
    const { records, unreadable } = readHostRecords(this.options.dataDir);
    for (const hostId of unreadable) {
      this.options.log.warn({ hostId }, "host record unreadable; removing");
      removeHostFiles(this.options.dataDir, hostId);
    }
    await Promise.all(records.map((record) => this.reattach(record)));
    await this.checkRelease();
  }

  /** Reacts to `pi update`: re-reads `current-version` whenever the install folder changes. */
  watchRelease(): void {
    if (this.watcher) return;
    const installDir = join(this.options.agentDir ?? defaultAgentDir(this.options.env), "install");
    try {
      this.watcher = watch(installDir, (_event, file) => {
        if (file !== "current-version") return;
        this.checkRelease().catch((error: unknown) =>
          this.options.log.error({ err: error }, "release check failed"),
        );
      });
      this.watcher.unref();
    } catch (error) {
      this.options.log.warn({ err: error, installDir }, "cannot watch pi's install folder");
    }
  }

  /**
   * Resolves the release new hosts use, snapshotting it when it is new, drains hosts on another
   * release and deletes snapshots no host uses.
   */
  async checkRelease(): Promise<void> {
    await this.lock("hosts", async () => {
      this.target = await this.targetFor(this.choose());
      for (const host of this.hosts.values()) {
        if (host.draining || host.releaseDir === this.target.releaseDir) continue;
        this.options.log.info(
          { hostId: host.hostId, from: host.releaseDir ?? "bundled", to: this.target.label },
          "draining host on an older pi release",
        );
        await host
          .drain()
          .catch((error: unknown) =>
            this.options.log.warn({ err: error, hostId: host.hostId }, "drain failed"),
          );
      }
      this.prune();
    });
  }

  /**
   * The host to open `sessionKey` on: a running host of `hostClass` on the current release with
   * room, or a new one. Counts the session against the host until `releaseSession`, so call that
   * when `session.open` fails too: a host the manager thinks holds sessions is reported lost if it
   * exits.
   */
  async acquire(hostClass: HostClass, sessionKey: string): Promise<HostClient> {
    const existing = this.hostFor(sessionKey);
    if (existing) return existing;
    return this.lock("hosts", async () => {
      const target = this.target ?? (await this.targetFor(this.choose()));
      this.target = target;
      const capacity = hostClass === "tree" ? (this.options.treeCapacity ?? 8) : Infinity;
      const host =
        [...this.hosts.values()].find(
          (candidate) =>
            candidate.hostClass === hostClass &&
            !candidate.draining &&
            candidate.releaseDir === target.releaseDir &&
            candidate.sessionCount < capacity,
        ) ?? (await this.spawn(hostClass, target));
      host.reserve(sessionKey);
      return host;
    });
  }

  /** The session closed: free its slot. A draining host exits on its own at zero sessions. */
  releaseSession(sessionKey: string): void {
    this.hostFor(sessionKey)?.release(sessionKey);
  }

  hostFor(sessionKey: string): HostClient | undefined {
    for (const host of this.hosts.values()) if (host.hasSession(sessionKey)) return host;
    return undefined;
  }

  list(): HostClient[] {
    return [...this.hosts.values()];
  }

  /** The release new hosts load: the last one `checkRelease` picked. */
  release(): ReleaseChoice {
    return this.target?.choice ?? this.choose();
  }

  /** Server shutdown: close the sockets and leave the hosts running for the next server. */
  detach(): void {
    this.watcher?.close();
    this.watcher = undefined;
    for (const host of this.hosts.values()) {
      this.closing.add(host.hostId);
      host.dispose();
    }
    this.hosts.clear();
  }

  /** Stops every host: `canopy stop`, uninstall, tests. */
  async shutdownAll(options: { graceful: boolean }): Promise<void> {
    const hosts = [...this.hosts.values()];
    this.detach();
    await Promise.all(hosts.map((host) => stopHost(host.record, this.options.dataDir, options)));
    this.prune();
  }

  private choose(): ReleaseChoice {
    return this.options.resolveRelease?.() ?? resolveRelease(this.options.agentDir);
  }

  private async targetFor(choice: ReleaseChoice): Promise<Target> {
    if (choice.source === "bundled") {
      return {
        choice,
        release: "bundled",
        releaseDir: undefined,
        label: `bundled ${choice.version}`,
      };
    }
    const snapshot = await snapshotRelease({
      dataDir: this.options.dataDir,
      releaseDir: choice.releaseDir,
      version: choice.version,
    });
    return { choice, release: snapshot, releaseDir: snapshot, label: choice.version };
  }

  private async spawn(hostClass: HostClass, target: Target): Promise<HostClient> {
    const hostId = `${hostClass}-${randomBytes(4).toString("hex")}`;
    const record = await spawnHost({
      hostId,
      hostClass,
      dataDir: this.options.dataDir,
      logsDir: this.options.logsDir,
      release: target.release,
      env: this.options.env ?? process.env,
    });
    this.options.log.info({ hostId, hostClass, pid: record.pid, pi: target.label }, "host started");
    const client = await this.connect(record);
    if (!client) throw new Error(`host ${hostId} started but refused the connection`);
    if (client.releaseDir !== target.releaseDir) {
      // The host could not load the snapshot and fell back to its bundled SDK. Follow it, or
      // every later `acquire` would skip this host as off-release and start another.
      this.options.log.warn(
        { hostId, wanted: target.label, got: client.hello.pi.version },
        "host did not load the pi snapshot; new hosts use the bundled SDK",
      );
      this.target = {
        choice: {
          source: "bundled",
          version: client.hello.pi.version,
          reason: "release-missing",
          note: client.hello.pi.note ?? `The host could not load pi ${target.label}.`,
        },
        release: "bundled",
        releaseDir: undefined,
        label: `bundled ${client.hello.pi.version}`,
      };
    }
    return client;
  }

  private async reattach(record: HostRecord): Promise<void> {
    if (!isHostAlive(record)) {
      this.options.log.info({ hostId: record.hostId }, "host record of a dead host; removing");
      removeHostFiles(this.options.dataDir, record.hostId);
      return;
    }
    const client = await this.connect(record);
    if (client) {
      this.options.log.info(
        { hostId: record.hostId, sessions: client.sessionCount },
        "reattached to host",
      );
    }
  }

  private async connect(record: HostRecord): Promise<HostClient | undefined> {
    let client: HostClient;
    try {
      client = await HostClient.connect(record, this.options.bind);
    } catch (error) {
      // A host from another build (protocol mismatch) or one whose socket is gone cannot be used;
      // stop it so its sessions' write locks free up for a host that can.
      const reason = error instanceof HostProtocolMismatch ? "protocol mismatch" : "unreachable";
      this.options.log.warn({ err: error, hostId: record.hostId }, `stopping host: ${reason}`);
      await stopHost(record, this.options.dataDir, { graceful: true, timeoutMs: 5_000 });
      return undefined;
    }
    this.hosts.set(record.hostId, client);
    client.onClose(() => this.onClosed(client));
    return client;
  }

  private onClosed(client: HostClient): void {
    const { hostId } = client;
    if (this.hosts.get(hostId) === client) this.hosts.delete(hostId);
    if (this.closing.delete(hostId)) return;
    const alive = isHostAlive(client.record);
    if (!alive) removeHostFiles(this.options.dataDir, hostId);
    this.prune();
    // A draining host exits by itself once its last session closes: expected. Its socket can close
    // before the process is gone, so it may still look alive here; a later `start` clears its files.
    if (client.draining && client.sessionCount === 0) {
      this.options.log.info({ hostId }, "drained host exited");
      return;
    }
    const reason: HostLostReason = alive ? "disconnected" : "exited";
    this.options.log.warn({ hostId, reason, sessions: client.sessionCount }, "host lost");
    this.options.onHostLost?.(client.record, reason, client.sessionKeys());
  }

  /** Deletes snapshots that neither a host nor the current target uses. */
  private prune(): void {
    const inUse = new Set<string>();
    if (this.target?.releaseDir) inUse.add(this.target.releaseDir);
    for (const host of this.hosts.values()) if (host.releaseDir) inUse.add(host.releaseDir);
    for (const { pi } of readHostRecords(this.options.dataDir).records) {
      if (pi.releaseDir) inUse.add(pi.releaseDir);
    }
    for (const removed of pruneSnapshots(this.options.dataDir, inUse)) {
      this.options.log.info({ snapshot: removed }, "removed unused pi snapshot");
    }
  }
}
