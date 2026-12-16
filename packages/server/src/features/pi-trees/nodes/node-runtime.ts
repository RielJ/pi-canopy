/**
 * Opens and closes pi-engine nodes' sessions on `tree` hosts (option1-rewrite.md R6, "Processes").
 * It is the {@link PiNodeSessions} the pi {@link NodeEngine} delivers through:
 *
 * - A delivery to a closed node opens its session first: a host that still has it (a server
 *   restart) is reattached, else the node's session file is resumed, else a new one is created in
 *   `sessionDir`. Opens on one host run one at a time (SP5: concurrent opens gain nothing and race
 *   the settings lock).
 * - A session idle for `idleMs` (10 min) is closed; the next delivery reopens it from its file. A
 *   running or waiting session (a card, background work) is never closed for idleness.
 * - A lost host marks its nodes `interrupted`; the next delivery reopens them once the dead host's
 *   file lock is stale (10 s). Until then the open fails `locked` and the outbox retries it. A
 *   host that died (not one whose socket closed) reports each node that was mid-run through
 *   `onCrashed`, which queues the note that resumes it; the host repairs the open tool calls.
 * - After a server restart, {@link NodeRuntime.reattach} takes back the sessions hosts kept, so a
 *   run that ended while the server was down settles and one still going is seen to its end.
 *
 * Host statuses are written to the node's row, which the views read.
 */
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { ProtocolError } from "@pi-canopy/host/protocol/connection";
import type { DenyEntry } from "@pi-canopy/host/protocol/deny-defaults";
import {
  HOST_ERROR,
  type NodePolicy,
  type SessionEvent,
  type SessionStatus,
  type ToolDescriptor,
} from "@pi-canopy/host/protocol/messages";
import type { Logger } from "pino";
import type { HostConnection } from "@/features/engine/hosts/host-client";
import type { HostLostReason, HostManager } from "@/features/engine/hosts/host-manager";
import type { SessionHandler, SessionRouter } from "@/features/engine/hosts/session-router";
import type { NodeRunState } from "@/features/engine/ports/node-engine";
import type { OpenNodeSession, PiNodeSessions } from "@/features/engine/ports/node-engine-pi";
import { createKeyedLock } from "@/lib/keyed-lock";
import type { NodeRow, NodeStatus, TreeRows } from "../tree-rows";

/** How long an idle node keeps its session open. */
export const NODE_IDLE_MS = 10 * 60_000;

export interface NodeRuntimeOptions {
  rows: Pick<TreeRows, "node" | "setSession" | "setStatus" | "trees" | "nodes">;
  hosts: () => Promise<Pick<HostManager, "acquire" | "hostFor" | "releaseSession">>;
  router: Pick<SessionRouter, "register" | "children">;
  /** Where new node session files go (`<dataDir>/sessions`). */
  sessionDir: string;
  log: Pick<Logger, "info" | "warn">;
  /** The canopy tools a node's session offers; default none. */
  tools?: (node: NodeRow) => ToolDescriptor[];
  /** The guard policy pushed with the open; default none (calls unchecked). */
  policy?: (node: NodeRow) => NodePolicy | undefined | Promise<NodePolicy | undefined>;
  /**
   * Gives a node with no folder one before it opens (a child's worktree) and returns it. Without
   * it, opening a node with no folder fails.
   */
  prepare?: (node: NodeRow) => Promise<string>;
  /** Settings' deny-list for tree hosts; omit for the host's defaults. */
  denyList?: () => DenyEntry[];
  /** `canopy.tool`, `canopy.hook` and dialogs from the node's session. */
  handler?: (node: NodeRow) => Pick<SessionHandler, "tool" | "hook" | "dialog">;
  /** Every event the node's session sends. */
  onEvent?: (nodeId: string, event: SessionEvent) => void;
  /**
   * A new session is about to open for the node. Its events may number from 1 again (another
   * host), so a reader that skips repeats by `seq` starts over.
   */
  onOpen?: (nodeId: string) => void;
  /** The node waits on an open card: its row reads `waiting` whatever its session does. */
  waitsOnCard?: (nodeId: string) => boolean;
  /**
   * The node's session reported idle (its run ended, not on an error) and it waits on no card.
   * Not called for the idle a fresh open starts in: no run has ended yet.
   */
  onIdle?: (nodeId: string) => void;
  /** The node's host died while the node ran or waited; its turn did not finish. */
  onCrashed?: (nodeId: string) => void;
  idleMs?: number;
}

interface LiveNode {
  readonly nodeId: string;
  readonly connection: HostConnection;
  status: SessionStatus;
  idleTimer: NodeJS.Timeout | undefined;
  unregister: () => void;
  /** Close the session once its run ends: it waits on a card past the hold (`park`). */
  parkWhenIdle: boolean;
}

export class NodeRuntime implements PiNodeSessions {
  private readonly live = new Map<string, LiveNode>();
  /** One open or close at a time per node. */
  private readonly nodeLock = createKeyedLock();
  /** One `session.open` at a time per host (SP5). */
  private readonly hostLock = createKeyedLock();

  constructor(private readonly options: NodeRuntimeOptions) {}

  async state(nodeId: string): Promise<NodeRunState | undefined> {
    if (this.options.rows.node(nodeId) === undefined) return undefined;
    const live = this.live.get(nodeId);
    return live === undefined ? "closed" : runState(live.status);
  }

  openNow(nodeId: string): OpenNodeSession | undefined {
    const live = this.live.get(nodeId);
    return live === undefined ? undefined : { connection: live.connection, sessionKey: nodeId };
  }

  async ensureOpen(nodeId: string): Promise<OpenNodeSession> {
    const open = this.openNow(nodeId);
    if (open !== undefined) return open;
    return this.nodeLock(nodeId, async () => {
      const again = this.openNow(nodeId);
      if (again !== undefined) return again;
      const row = this.options.rows.node(nodeId);
      if (row === undefined) throw new Error(`unknown node ${nodeId}`);
      await this.open(row);
      const opened = this.openNow(nodeId);
      if (opened === undefined) throw new Error(`node ${nodeId} closed while it opened`);
      return opened;
    });
  }

  /** Closes the node's session if it is open. Its file stays; a delivery reopens it. */
  close(nodeId: string): Promise<void> {
    return this.nodeLock(nodeId, () => this.closeLive(nodeId, () => true));
  }

  /**
   * Parks the node (plan D3): its session closes once the current run ends, so a node waiting on
   * the user holds no host slot. The session file stays; a later delivery reopens it.
   */
  park(nodeId: string): void {
    const live = this.live.get(nodeId);
    if (live === undefined) return;
    live.parkWhenIdle = true;
    if (runState(live.status) === "idle") this.idleClose(live);
  }

  /**
   * Sends the node's current policy to its open session, so a change (a tool the user turned on)
   * reaches its next model request. A closed node reads its policy when it opens.
   */
  async pushPolicy(nodeId: string): Promise<void> {
    const live = this.live.get(nodeId);
    const row = this.options.rows.node(nodeId);
    if (live === undefined || row === undefined || this.options.policy === undefined) return;
    const policy = await this.options.policy(row);
    if (policy === undefined) return;
    await live.connection.request("session.setPolicy", { sessionKey: nodeId, policy });
  }

  /** Rewrites the node's row status after its cards changed. */
  refresh(nodeId: string): void {
    const live = this.live.get(nodeId);
    if (live !== undefined && live.status !== "closed") {
      this.setRow(nodeId, rowStatus(live.status));
      return;
    }
    // No session: a parked node whose card was answered reads as closed until it reopens.
    const row = this.options.rows.node(nodeId);
    if (row !== undefined) this.setRow(nodeId, row.status === "waiting" ? "closed" : row.status);
  }

  /**
   * Server start: reattaches every node a host still holds. One that was mid-run and is idle now
   * finished while the server was down, so it is reported idle like a run that ends live.
   */
  async reattach(): Promise<void> {
    const { rows, log } = this.options;
    // Only a node whose row says its session is open can be on a host; with none, no host starts.
    // A fork whose file was written but never recorded (the server died between) opens again: the
    // host finds the file in the node's own folder instead of forking twice.
    const all = rows.trees().flatMap((tree) => rows.nodes(tree.id));
    const candidates = all.filter(
      (node) => node.status !== "closed" && node.sessionFile !== undefined,
    );
    for (const node of all) {
      if (node.fork === undefined || node.sessionFile !== undefined) continue;
      this.ensureOpen(node.id).catch((err: unknown) =>
        log.warn({ err, nodeId: node.id }, "could not finish a pi node's fork"),
      );
    }
    if (candidates.length === 0) return;
    const hosts = await this.options.hosts();
    for (const node of candidates) {
      if (this.live.has(node.id)) continue;
      const wasRunning = node.status === "running" || node.status === "waiting";
      if (hosts.hostFor(node.id) === undefined) {
        // Its host died while the server was down, so nobody reported it lost.
        if (wasRunning) {
          rows.setStatus(node.id, "interrupted");
          this.options.onCrashed?.(node.id);
        }
        continue;
      }
      try {
        await this.ensureOpen(node.id);
      } catch (err) {
        log.warn({ err, nodeId: node.id }, "could not reattach a pi node");
        continue;
      }
      const live = this.live.get(node.id);
      if (wasRunning && live?.status === "idle" && this.options.waitsOnCard?.(node.id) !== true) {
        this.options.onIdle?.(node.id);
      }
    }
  }

  /** Server shutdown: stop the idle timers. Hosts keep the sessions for the next server. */
  dispose(): void {
    for (const live of this.live.values()) {
      clearTimeout(live.idleTimer);
      live.unregister();
    }
    this.live.clear();
  }

  private async open(found: NodeRow): Promise<void> {
    const { options } = this;
    let row = found;
    if (row.cwd === undefined && options.prepare !== undefined) {
      row = { ...row, cwd: await options.prepare(row) };
    }
    if (row.cwd === undefined) throw new Error(`node ${row.id} has no worktree`);
    const cwd = row.cwd;
    const hosts = await options.hosts();
    let live: LiveNode | undefined;
    const unregister = options.router.register(row.id, {
      ...options.handler?.(row),
      event: (event) => options.onEvent?.(row.id, event),
      status: (status, detail) => {
        if (live === undefined) return;
        this.onStatus(live, status, detail);
        if (
          status === "idle" &&
          this.live.get(live.nodeId) === live &&
          this.options.waitsOnCard?.(live.nodeId) !== true
        ) {
          options.onIdle?.(live.nodeId);
        }
      },
      lost: (reason) => this.onLost(row.id, reason),
    });
    try {
      const reattached = hosts.hostFor(row.id);
      const host = reattached ?? (await hosts.acquire("tree", row.id));
      // A session the host kept may be mid-run; a new one starts idle.
      let status: SessionStatus = "idle";
      if (reattached === undefined) {
        options.onOpen?.(row.id);
        const tools = options.tools?.(row) ?? [];
        const policy = await options.policy?.(row);
        const opened = await this.hostLock(host.hostId, () =>
          host.connection.request("session.open", {
            sessionKey: row.id,
            requestId: randomUUID(),
            role: "node",
            cwd,
            ...sessionSource(row, options.sessionDir),
            ...(options.denyList === undefined ? {} : { deny: options.denyList() }),
            canopyTools: tools,
            ...(policy === undefined ? {} : { policy }),
          }),
        ).catch((error: unknown) => {
          hosts.releaseSession(row.id);
          throw error;
        });
        for (const warning of opened.warnings) {
          options.log.warn({ nodeId: row.id, warning }, "node session warning");
        }
        options.rows.setSession(row.id, { sessionFile: opened.file, hostId: host.hostId });
      } else {
        const now = await host.connection.request("session.replay", {
          sessionKey: row.id,
          sinceSeq: Number.MAX_SAFE_INTEGER,
        });
        if (now.status !== undefined && now.status !== "closed") status = now.status;
        options.router.children(row.id, now.children);
      }
      live = {
        nodeId: row.id,
        connection: host.connection,
        status,
        idleTimer: undefined,
        unregister,
        parkWhenIdle: false,
      };
      this.live.set(row.id, live);
      this.onStatus(live, status, undefined);
    } catch (error) {
      unregister();
      throw error;
    }
  }

  private onStatus(live: LiveNode, status: SessionStatus, detail: string | undefined): void {
    if (this.live.get(live.nodeId) !== live) return;
    live.status = status;
    if (status === "error") {
      this.options.log.warn({ nodeId: live.nodeId, detail }, "node session error");
    }
    if (status === "closed") {
      this.drop(live);
      this.setRow(live.nodeId, "closed");
      return;
    }
    this.setRow(live.nodeId, rowStatus(status));
    clearTimeout(live.idleTimer);
    live.idleTimer = undefined;
    if (runState(status) === "idle" && live.parkWhenIdle) {
      this.idleClose(live);
      return;
    }
    if (runState(status) === "idle") {
      live.idleTimer = setTimeout(() => this.idleClose(live), this.options.idleMs ?? NODE_IDLE_MS);
      live.idleTimer.unref();
    }
  }

  private idleClose(live: LiveNode): void {
    this.nodeLock(live.nodeId, () =>
      this.closeLive(
        live.nodeId,
        (current) => current === live && runState(live.status) === "idle",
      ),
    ).catch((error: unknown) =>
      this.options.log.warn({ err: error, nodeId: live.nodeId }, "idle close failed"),
    );
  }

  private async closeLive(nodeId: string, still: (live: LiveNode) => boolean): Promise<void> {
    const live = this.live.get(nodeId);
    if (live === undefined || !still(live)) return;
    this.drop(live);
    try {
      await live.connection
        .request("session.close", { sessionKey: nodeId, requestId: randomUUID() })
        .catch((error: unknown) => {
          // Unknown session: the host already closed it.
          if (!(error instanceof ProtocolError && error.code === HOST_ERROR.unknownSession)) {
            throw error;
          }
        });
    } finally {
      (await this.options.hosts()).releaseSession(nodeId);
      this.setRow(nodeId, "closed");
    }
  }

  private setRow(nodeId: string, status: NodeStatus): void {
    const waits = this.options.waitsOnCard?.(nodeId) === true;
    this.options.rows.setStatus(nodeId, waits ? "waiting" : status);
  }

  private onLost(nodeId: string, reason: HostLostReason): void {
    const live = this.live.get(nodeId);
    if (live === undefined) return;
    const midRun = runState(live.status) === "running" || runState(live.status) === "waiting";
    this.drop(live);
    this.options.rows.setStatus(nodeId, "interrupted");
    if (reason === "exited" && midRun) this.options.onCrashed?.(nodeId);
  }

  private drop(live: LiveNode): void {
    clearTimeout(live.idleTimer);
    live.idleTimer = undefined;
    live.unregister();
    if (this.live.get(live.nodeId) === live) this.live.delete(live.nodeId);
  }
}

/**
 * Where `session.open` finds the node's session. A forked node lives in its own folder under
 * `sessionDir`: it runs under its parent's pi session id (SP2, for the prompt cache), and pi names
 * files by time and id, so two forks in one folder could collide. Its first open copies the
 * parent's file up to the fork's entry; later opens resume the copy.
 */
export function sessionSource(
  row: Pick<NodeRow, "id" | "sessionFile" | "fork">,
  sessionDir: string,
):
  | { sessionDir: string; file: string }
  | { sessionDir: string; forkFrom: string; forkLeaf?: string; reuseSessionId: true }
  | { sessionDir: string } {
  const dir = row.fork === undefined ? sessionDir : join(sessionDir, row.id);
  if (row.sessionFile !== undefined) return { sessionDir: dir, file: row.sessionFile };
  if (row.fork === undefined) return { sessionDir: dir };
  return {
    sessionDir: dir,
    forkFrom: row.fork.from,
    ...(row.fork.leaf === undefined ? {} : { forkLeaf: row.fork.leaf }),
    reuseSessionId: true,
  };
}

function runState(status: SessionStatus): NodeRunState {
  switch (status) {
    case "running":
      return "running";
    case "waiting":
      return "waiting";
    case "closed":
      return "closed";
    case "opening":
    case "idle":
    case "error":
      return "idle";
  }
}

function rowStatus(status: Exclude<SessionStatus, "closed">): NodeStatus {
  return runState(status) === "closed" ? "closed" : runState(status);
}
