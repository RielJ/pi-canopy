/**
 * Terminal tabs: plain pi sessions in a project's checkout, outside any tree. Each tab is one
 * session on the `interactive` host under the key `terminal:<tabId>`, with its session file in pi's
 * own folder for the cwd, so a `pi` in a terminal can resume it. No thread or tree row is made.
 *
 * A tab whose session is not open here (a restarted server, a lost host) opens on first use: a host
 * that still has it is taken back, else the session file is resumed.
 */
import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { ProtocolError } from "@pi-canopy/host/protocol/connection";
import { HOST_ERROR } from "@pi-canopy/host/protocol/messages";
import { readSessionFile } from "@pi-canopy/host/protocol/read-session";
import { CANOPY_ENTRIES_EVENT, CanopyEntriesEvent } from "@pi-canopy/host/protocol/session-entries";
import type { ProjectId, Ts } from "@pi-canopy/shared/keys";
import type { TerminalSendRequest } from "@pi-canopy/shared/terminal/terminal-requests";
import {
  type CreateTerminalTabRequest,
  type TerminalTab,
  type TerminalTabId,
  terminalThreadId,
} from "@pi-canopy/shared/terminal/terminal-tab";
import type { Logger } from "pino";
import { ApiRouteError } from "@/app/errors";
import type { HostClient } from "@/features/harness/pi/hosts/host-client";
import type { HostManager } from "@/features/harness/pi/hosts/host-manager";
import type { SessionRouter } from "@/features/harness/pi/hosts/session-router";
import { createKeyedLock } from "@/lib/keyed-lock";
import type { TabRow, TabRows } from "./tab-rows";
import { type TabChange, TabSession } from "./tab-session";

const NEW_TAB_TITLE = "New tab";
const TITLE_MAX = 60;
/** A killed host's lock on a session file counts as held for 10 s (`LOCK_OPTIONS.stale`). */
const DEAD_LOCK_MS = 12_000;
const LOCK_RETRY_MS = 500;

export type TerminalTabsDeps = {
  readonly rows: TabRows;
  /** `PiHarness.terminalAccess()`: one manager owns the hosts of a data folder. */
  readonly router: SessionRouter;
  readonly hosts: () => Promise<HostManager>;
  /** The project's checkout; undefined for an unknown or removed project. */
  readonly projectCwd: (projectId: ProjectId) => string | undefined;
  readonly log: Pick<Logger, "warn">;
  readonly now: () => Ts;
};

export function notFound(message: string): ApiRouteError {
  return new ApiRouteError({ status: 404, code: "not_found", message });
}

export function conflict(message: string): ApiRouteError {
  return new ApiRouteError({ status: 409, code: "conflict", message });
}

function titleFrom(text: string): string {
  const line = text.trim().split("\n")[0]?.trim() ?? "";
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
}

export class TerminalTabs {
  private readonly sessions = new Map<TerminalTabId, TabSession>();
  /** Per tab, across the sessions it opens. */
  private readonly watchers = new Map<TerminalTabId, Set<(change: TabChange) => void>>();
  /** When a tab's host last went away. */
  private readonly lostAt = new Map<TerminalTabId, number>();
  /** One open, send or close at a time per tab. */
  private readonly lock = createKeyedLock();

  constructor(private readonly deps: TerminalTabsDeps) {}

  /** The project's open tabs. One whose session outlived a server restart is taken back first. */
  async list(projectId: ProjectId): Promise<TerminalTab[]> {
    this.cwdOf(projectId);
    const rows = this.deps.rows.listOpen(projectId);
    if (rows.some((row) => !this.sessions.has(row.id))) {
      const hosts = await this.deps.hosts();
      await Promise.all(
        rows.map(async (row) => {
          if (this.sessions.has(row.id)) return;
          if (hosts.hostFor(terminalThreadId(row.id)) === undefined) return;
          await this.live(row.id).catch((error: unknown) => {
            this.deps.log.warn({ err: error, tabId: row.id }, "terminal tab did not reattach");
          });
        }),
      );
    }
    return this.deps.rows.listOpen(projectId).map((row) => this.toTab(row));
  }

  /** An open tab, or undefined. */
  get(tabId: TerminalTabId): TerminalTab | undefined {
    const row = this.deps.rows.get(tabId);
    return row === undefined || row.closedAt !== undefined ? undefined : this.toTab(row);
  }

  /** The tab's session on this server; undefined while none is open. */
  session(tabId: TerminalTabId): TabSession | undefined {
    return this.sessions.get(tabId);
  }

  /** Calls `listener` on every change until the returned function runs. */
  watch(tabId: TerminalTabId, listener: (change: TabChange) => void): () => void {
    const set = this.watchers.get(tabId) ?? new Set();
    this.watchers.set(tabId, set);
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0 && this.watchers.get(tabId) === set) this.watchers.delete(tabId);
    };
  }

  create(projectId: ProjectId, request: CreateTerminalTabRequest): Promise<TerminalTab> {
    return this.lock(`create:${request.requestId}`, async () => {
      const earlier = this.deps.rows.byRequest(request.requestId);
      if (earlier !== undefined) {
        if (earlier.projectId === projectId) return this.toTab(earlier);
        throw conflict("This request already opened a tab in another project.");
      }
      const cwd = this.cwdOf(projectId);
      const now = this.deps.now();
      const id = randomUUID();
      this.deps.rows.insert({
        id,
        requestId: request.requestId,
        projectId,
        cwd,
        sessionFile: undefined,
        resumed: false,
        title: NEW_TAB_TITLE,
        model: undefined,
        thinking: undefined,
        createdAt: now,
        lastActiveAt: now,
      });
      try {
        await this.live(id);
      } catch (error) {
        // Without its row, a retry of the request opens the tab.
        this.deps.rows.remove(id);
        throw error;
      }
      return this.toTab(this.require(id));
    });
  }

  /** Answers once pi took the message. A `requestId` pi took before is not sent again. */
  async send(tabId: TerminalTabId, request: TerminalSendRequest): Promise<void> {
    await this.live(tabId);
    await this.lock(tabId, async () => {
      const { session, connection } = this.openSession(tabId);
      const sessionKey = terminalThreadId(tabId);
      const { requestId, text, mode } = request;
      // pi keeps the ids in the session file, so this holds across a restart.
      const { found } = await connection.request("session.hasRequest", { sessionKey, requestId });
      if (found) return;
      if (mode === "prompt" && session.running) {
        throw conflict("The tab is running. Steer or follow up instead.");
      }
      // The run can have ended since the web chose the mode: then it starts the next one.
      const whenBusy = mode === "prompt" ? undefined : mode;
      session.expect({ requestId, text, whenBusy });
      await connection
        .request("session.prompt", {
          sessionKey,
          requestId,
          text,
          images: request.images.map(({ mimeType, data }) => ({ mimeType, data })),
          ...(whenBusy === undefined ? {} : { whenBusy }),
        })
        .catch((error: unknown) => {
          throw error instanceof ProtocolError ? conflict(error.message) : error;
        });
      const row = this.require(tabId);
      const title = row.title === NEW_TAB_TITLE ? titleFrom(text) : "";
      this.deps.rows.update(tabId, {
        lastActiveAt: this.deps.now(),
        ...(title === "" ? {} : { title }),
      });
      this.notify(tabId, { kind: "state" });
    });
  }

  /** Stops the running turn. Outside the tab's lock, so it also stops a prompt still going in. */
  async abort(tabId: TerminalTabId): Promise<void> {
    this.require(tabId);
    const host = await this.hostOf(tabId);
    await host?.connection.request("session.abort", { sessionKey: terminalThreadId(tabId) });
  }

  /** Closes the session and the tab. The session file stays, for History. Idempotent. */
  async close(tabId: TerminalTabId, requestId: string): Promise<void> {
    if (this.deps.rows.get(tabId) === undefined) throw notFound(`No Terminal tab ${tabId}.`);
    await this.lock(tabId, async () => {
      if (this.deps.rows.get(tabId)?.closedAt !== undefined) return;
      const sessionKey = terminalThreadId(tabId);
      const host = await this.hostOf(tabId);
      if (host !== undefined) {
        await host.connection
          .request("session.close", { sessionKey, requestId })
          .catch((error: unknown) => {
            // The host closed it already.
            const gone = error instanceof ProtocolError && error.code === HOST_ERROR.unknownSession;
            if (!gone) throw error;
          });
        (await this.deps.hosts()).releaseSession(sessionKey);
      }
      this.sessions.get(tabId)?.unregister();
      this.sessions.delete(tabId);
      this.deps.rows.update(tabId, { closedAt: this.deps.now() });
      this.notify(tabId, { kind: "state" });
    });
  }

  /** The tab's session, opened first when needed. */
  async live(tabId: TerminalTabId): Promise<TabSession> {
    return (
      this.sessions.get(tabId) ??
      this.lock(tabId, async () => this.sessions.get(tabId) ?? this.open(this.require(tabId)))
    );
  }

  private async open(row: TabRow): Promise<TabSession> {
    const hosts = await this.deps.hosts();
    const holder = hosts.hostFor(terminalThreadId(row.id));
    const session =
      holder === undefined ? await this.openOnHost(row, hosts) : await this.reattach(row, holder);
    this.sessions.set(row.id, session);
    this.notify(row.id, { kind: "reset" });
    return session;
  }

  /** The host kept the session: its events since the last saved entry say what runs now. */
  private async reattach(row: TabRow, host: HostClient): Promise<TabSession> {
    const sessionKey = terminalThreadId(row.id);
    const { events, status, gap } = await host.connection.request("session.replay", {
      sessionKey,
      sinceSeq: 0,
    });
    const saved = await this.entriesOf(row);
    // The replay brings its own entries again, so the session starts from the ones before them.
    const first = events.flatMap(({ event }) => {
      if (event.type !== CANOPY_ENTRIES_EVENT) return [];
      const parsed = CanopyEntriesEvent.safeParse(event);
      return parsed.success ? [parsed.data.first] : [];
    })[0];
    const session = this.register(
      row,
      first === undefined ? saved : saved.filter(({ ordinal }) => ordinal < first),
    );
    session.connection = host.connection;
    session.holdEvents();
    try {
      const last = events.at(-1)?.seq ?? 0;
      // Those between the first replay and the registration.
      const missed = await host.connection.request("session.replay", {
        sessionKey,
        sinceSeq: last,
      });
      session.replayed({
        events: [...events, ...missed.events],
        status: missed.status ?? status,
        gap: gap !== undefined,
      });
      return session;
    } catch (error) {
      session.unregister();
      throw error;
    }
  }

  private async openOnHost(row: TabRow, hosts: HostManager): Promise<TabSession> {
    const session = this.register(row, await this.entriesOf(row));
    try {
      const { host, opened } = await this.requestOpen(row, hosts);
      for (const warning of opened.warnings) {
        this.deps.log.warn({ tabId: row.id, warning }, "terminal session warning");
      }
      session.connection = host.connection;
      const { model, thinking } = opened.current;
      this.deps.rows.update(row.id, {
        sessionFile: opened.file,
        model: model === undefined ? undefined : { provider: model.provider, id: model.modelId },
        thinking,
      });
      if (session.status === "opening") session.onStatus("idle");
      return session;
    } catch (error) {
      session.unregister();
      throw error;
    }
  }

  private async requestOpen(row: TabRow, hosts: HostManager) {
    const sessionKey = terminalThreadId(row.id);
    for (;;) {
      const host = await hosts.acquire("interactive", sessionKey);
      try {
        const opened = await host.connection.request("session.open", {
          sessionKey,
          requestId: randomUUID(),
          role: "terminal",
          cwd: row.cwd,
          canopyTools: [],
          ...(row.sessionFile === undefined ? {} : { file: row.sessionFile }),
        });
        return { host, opened };
      } catch (error) {
        hosts.releaseSession(sessionKey);
        const locked = error instanceof ProtocolError && error.code === HOST_ERROR.locked;
        // The lock can be the tab's own, left by the host that just died.
        const left = (this.lostAt.get(row.id) ?? -Infinity) + DEAD_LOCK_MS - Date.now();
        if (!locked || left <= 0) throw error;
        await setTimeout(LOCK_RETRY_MS);
      }
    }
  }

  private register(row: TabRow, entries: ConstructorParameters<typeof TabSession>[0]["entries"]) {
    const key = terminalThreadId(row.id);
    const session = new TabSession({
      key,
      cwd: row.cwd,
      entries,
      now: this.deps.now,
      changed: (change) => this.notify(row.id, change),
      warn: (fields, message) => this.deps.log.warn({ tabId: row.id, ...fields }, message),
    });
    session.unregister = this.deps.router.register(key, {
      event: (event) => session.onEvent(event),
      status: (status) => session.onStatus(status),
      lost: (reason) => {
        this.lostAt.set(row.id, Date.now());
        if (this.sessions.get(row.id) === session) this.sessions.delete(row.id);
        session.lost(reason);
      },
    });
    return session;
  }

  private async entriesOf(row: TabRow) {
    return row.sessionFile === undefined ? [] : (await readSessionFile(row.sessionFile)).entries;
  }

  /** The host that has the tab's session, one from before a server restart included. */
  private async hostOf(tabId: TerminalTabId): Promise<HostClient | undefined> {
    return (await this.deps.hosts()).hostFor(terminalThreadId(tabId));
  }

  private openSession(tabId: TerminalTabId) {
    this.require(tabId);
    const session = this.sessions.get(tabId);
    if (session?.connection === undefined) throw conflict("The tab's session closed. Try again.");
    return { session, connection: session.connection };
  }

  private notify(tabId: TerminalTabId, change: TabChange): void {
    for (const listener of this.watchers.get(tabId) ?? []) listener(change);
  }

  private cwdOf(projectId: ProjectId): string {
    const cwd = this.deps.projectCwd(projectId);
    if (cwd === undefined) throw notFound(`No project ${projectId}.`);
    return cwd;
  }

  private require(tabId: TerminalTabId): TabRow {
    const row = this.deps.rows.get(tabId);
    if (row === undefined || row.closedAt !== undefined) {
      throw notFound(`No Terminal tab ${tabId}.`);
    }
    return row;
  }

  private toTab(row: TabRow): TerminalTab {
    const session = this.sessions.get(row.id);
    return {
      id: row.id,
      projectId: row.projectId,
      harness: "pi",
      cwd: row.cwd,
      title: row.title,
      ...(row.sessionFile === undefined ? {} : { resumeId: row.sessionFile }),
      status: row.closedAt === undefined ? (session?.status ?? "idle") : "closed",
      ...(row.model === undefined ? {} : { model: row.model }),
      ...(row.thinking === undefined ? {} : { thinking: row.thinking }),
      ...(session?.readOnly === undefined ? {} : { readOnly: { holder: session.readOnly } }),
      createdAt: row.createdAt,
      lastActiveAt: row.lastActiveAt,
    };
  }
}
