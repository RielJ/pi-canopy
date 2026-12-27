/**
 * Owns the host processes (option1-rewrite.md, "Processes"). Hosts outlive the server: on start
 * the manager reattaches to the live ones and clears the files of dead ones. It places sessions on
 * hosts (see `Placement`), stops hosts that hold none, pins each host to the release snapshot it
 * started with, and drains hosts on an older release when `pi update` changes `current-version`
 * (SP10), and hosts on older canopy code after an update of canopy.
 */
import { randomBytes } from "node:crypto";
import { type FSWatcher, watch } from "node:fs";
import { join } from "node:path";
import type { HostRecord } from "@pi-canopy/host/protocol/host-record";
import { hostCodeId } from "@pi-canopy/host/protocol/host-code";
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

/**
 * Where a session goes: `own`, a host no other session gets, or `shared`, a host of up to 8.
 */
export type Placement = "own" | "shared";

/**
 * A session's own host is of the `interactive` class, so hosts and servers of different builds
 * still read each other's records. Its id tells it from the one host all Terminal tabs shared
 * before they became sessions; that one may still run after an update.
 */
const OWN_HOST_PREFIX = "own-";
const isOwn = (host: HostClient): boolean => host.hostId.startsWith(OWN_HOST_PREFIX);

const EMPTY_HOST_MS = 30_000;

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
  /** Sessions per `shared` host. Default 8. */
  sharedCapacity?: number;
  /**
   * How long a `shared` host without sessions stays, so a health check and the session
   * after it use one host. Default 30 s. An `own` host stops at once.
   */
  emptyHostMs?: number;
  /** Tests: pick the release without reading `agentDir`. */
  resolveRelease?: () => ReleaseChoice;
  /** Tests: the code new hosts run, without an edit to it. */
  hostCode?: () => Promise<string>;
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
  /** The stop of each host that holds no session now, by host id. */
  private readonly stops = new Map<string, NodeJS.Timeout>();
  private readonly lock = createKeyedLock();
  private target: Target | undefined;
  /** The code a host started now would run. */
  private code: string | undefined;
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
    for (const host of this.hosts.values()) this.stopIfEmpty(host);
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
   * release or on other canopy code, and deletes snapshots no host uses.
   */
  async checkRelease(): Promise<void> {
    await this.lock("hosts", async () => {
      this.target = await this.targetFor(this.choose());
      const code = await this.currentCode();
      for (const host of this.hosts.values()) {
        if (host.draining) continue;
        const { hostId } = host;
        if (host.releaseDir !== this.target.releaseDir) {
          this.options.log.info(
            { hostId, from: host.releaseDir ?? "bundled", to: this.target.label },
            "draining host on an older pi release",
          );
        } else if (host.code !== code) {
          this.options.log.info(
            { hostId, from: host.code ?? "unknown", to: code, sessions: host.sessionCount },
            "draining host on older canopy code",
          );
        } else continue;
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
   * The host to open `sessionKey` on: a running host of that placement on the current release and
   * code with room, or a new one. Counts the session against the host until `releaseSession`, so call that
   * when `session.open` fails too: a host the manager thinks holds sessions is reported lost if it
   * exits.
   */
  async acquire(placement: Placement, sessionKey: string): Promise<HostClient> {
    const existing = this.hostFor(sessionKey);
    if (existing) return existing;
    return this.lock("hosts", async () => {
      const target = this.target ?? (await this.targetFor(this.choose()));
      this.target = target;
      // Read again each time: under `just dev` an edit to host code does not restart the server.
      const code = await this.currentCode();
      const host =
        [...this.hosts.values()].find(
          (candidate) =>
            !candidate.draining &&
            candidate.releaseDir === target.releaseDir &&
            candidate.code === code &&
            this.hasRoom(candidate, placement),
        ) ?? (await this.spawn(placement, target, code));
      host.reserve(sessionKey);
      this.keep(host.hostId);
      return host;
    });
  }

  /** The session closed: free its slot. A host stops once it holds no session. */
  releaseSession(sessionKey: string): void {
    const host = this.hostFor(sessionKey);
    if (host === undefined) return;
    host.release(sessionKey);
    this.stopIfEmpty(host);
  }

  private hasRoom(host: HostClient, placement: Placement): boolean {
    switch (placement) {
      case "own":
        return false;
      case "shared":
        return host.hostClass === "tree" && host.sessionCount < (this.options.sharedCapacity ?? 8);
      default: {
        const _exhaustive: never = placement;
        return _exhaustive;
      }
    }
  }

  private stopIfEmpty(host: HostClient): void {
    if (host.sessionCount > 0 || host.draining || this.stops.has(host.hostId)) return;
    if (isOwn(host)) {
      this.drain(host);
      return;
    }
    const stop = setTimeout(() => {
      this.stops.delete(host.hostId);
      if (host.sessionCount === 0 && !host.draining) this.drain(host);
    }, this.options.emptyHostMs ?? EMPTY_HOST_MS);
    stop.unref();
    this.stops.set(host.hostId, stop);
  }

  private keep(hostId: string): void {
    clearTimeout(this.stops.get(hostId));
    this.stops.delete(hostId);
  }

  /** Marks the host at once, so `acquire` skips it; it exits when it holds no session. */
  private drain(host: HostClient): void {
    host.drain().catch((error: unknown) => {
      this.options.log.warn({ err: error, hostId: host.hostId }, "drain failed");
    });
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
    for (const hostId of this.stops.keys()) this.keep(hostId);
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

  /** The last known id when the files cannot be read: an update can replace them right now. */
  private async currentCode(): Promise<string> {
    try {
      this.code = await (this.options.hostCode ?? hostCodeId)();
    } catch (error) {
      if (this.code === undefined) throw error;
      this.options.log.warn({ err: error }, "cannot read the host's code");
    }
    return this.code;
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

  private async spawn(placement: Placement, target: Target, code: string): Promise<HostClient> {
    const hostClass: HostClass = placement === "shared" ? "tree" : "interactive";
    const prefix = placement === "own" ? OWN_HOST_PREFIX : `${hostClass}-`;
    const hostId = `${prefix}${randomBytes(4).toString("hex")}`;
    const record = await spawnHost({
      hostId,
      hostClass,
      dataDir: this.options.dataDir,
      logsDir: this.options.logsDir,
      release: target.release,
      code,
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
    this.keep(hostId);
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
