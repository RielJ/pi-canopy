/**
 * Terminal tabs: plain pi sessions in a project's checkout, outside any tree. Each tab is one
 * session on the `interactive` host under the key `terminal:<tabId>`, with its session file in pi's
 * own folder for the cwd, so a `pi` in a terminal can resume it. No thread or tree row is made.
 *
 * A tab whose session is not open here (a restarted server, a lost host) opens on first use: a host
 * that still has it is taken back, else the session file is resumed.
 */
import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { ProtocolError } from "@pi-canopy/host/protocol/connection";
import type { DenyEntry } from "@pi-canopy/host/protocol/deny-defaults";
import { HOST_ERROR, SessionHolder, ThinkingLevel } from "@pi-canopy/host/protocol/messages";
import { readSessionFile } from "@pi-canopy/host/protocol/read-session";
import { CANOPY_ENTRIES_EVENT, CanopyEntriesEvent } from "@pi-canopy/host/protocol/session-entries";
import type { AnswerableCard, CardAnswer, CardId } from "@pi-canopy/shared/cards/cards";
import type { AnswerCardResponse } from "@pi-canopy/shared/cards/project-cards";
import type { ProjectId, Ts } from "@pi-canopy/shared/keys";
import {
  TERMINAL_BUILTIN_COMMANDS,
  type TerminalCommand,
  type TerminalSendRequest,
} from "@pi-canopy/shared/terminal/terminal-requests";
import {
  type CreateTerminalTabRequest,
  type TerminalHistoryEntry,
  type TerminalSessionHolder,
  type TerminalTab,
  type TerminalTabId,
  terminalThreadId,
} from "@pi-canopy/shared/terminal/terminal-tab";
import type { ModelRef } from "@pi-canopy/shared/threads/thread-requests";
import type { Logger } from "pino";
import { z } from "zod";
import { ApiRouteError } from "@/app/errors";
import type { HostClient } from "@/features/harness/pi/hosts/host-client";
import type { HostManager } from "@/features/harness/pi/hosts/host-manager";
import type { SessionRouter } from "@/features/harness/pi/hosts/session-router";
import { createKeyedLock } from "@/lib/keyed-lock";
import type { TabCards } from "./tab-cards";
import { TabDialogs } from "./tab-dialogs";
import type { TabRow, TabRows, TabUpdate } from "./tab-rows";
import { type TabChange, TabSession } from "./tab-session";

const NEW_TAB_TITLE = "New tab";
const TITLE_MAX = 60;
/**
 * A killed host's lock is free at once (the host's `session-lock.ts`), except when it has no owner
 * record, as from an older host: then it counts as held for 10 s.
 */
const DEAD_LOCK_MS = 12_000;
const LOCK_RETRY_MS = 500;

export type TerminalTabsDeps = {
  readonly rows: TabRows;
  readonly cards: TabCards;
  /** `PiHarness.terminalAccess()`: one manager owns the hosts of a data folder. */
  readonly router: SessionRouter;
  readonly hosts: () => Promise<HostManager>;
  /** The project's checkout; undefined for an unknown or removed project. */
  readonly projectCwd: (projectId: ProjectId) => string | undefined;
  /** Settings' deny list for the Terminal's hosts; undefined: the host's default list. */
  readonly denyList: () => readonly Pick<DenyEntry, "name" | "reason">[] | undefined;
  readonly log: Pick<Logger, "warn">;
  readonly now: () => Ts;
};

const READ_ONLY =
  "Another process has this session open, so the tab is read-only. Fork into new tab to continue here.";

const LockedData = z.object({ holder: SessionHolder });

/** Who has the file of a `locked` refusal. A host that does not say means a canopy lock. */
function holderOf(error: ProtocolError): TerminalSessionHolder {
  const parsed = LockedData.safeParse(error.data);
  return parsed.success ? holderView(parsed.data.holder) : { by: "canopy" };
}

function holderView(holder: SessionHolder): TerminalSessionHolder {
  return holder.by === "pi" ? { by: "harness", pid: holder.pid } : holder;
}

export function notFound(message: string): ApiRouteError {
  return new ApiRouteError({ status: 404, code: "not_found", message });
}

function badRequest(message: string): ApiRouteError {
  return new ApiRouteError({ status: 400, code: "bad_request", message });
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

  private readonly dialogs: TabDialogs;

  constructor(private readonly deps: TerminalTabsDeps) {
    const { cards, log } = deps;
    this.dialogs = new TabDialogs({
      cards,
      log,
      hostOf: (tabId) => this.hostOf(tabId),
      changed: (tabId) => this.notify(tabId, { kind: "state" }),
    });
  }

  /** The project's open tabs. One whose session outlived a server restart is taken back first. */
  async list(projectId: ProjectId): Promise<TerminalTab[]> {
    this.cwdOf(projectId);
    await this.takeBack(this.deps.rows.listOpen(projectId));
    return this.deps.rows.listOpen(projectId).map((row) => this.toTab(row));
  }

  /**
   * Takes back every open tab whose host outlived a server restart. Until then nobody owns the
   * tab's session, and its new dialogs are refused.
   */
  takeBackAll(): Promise<void> {
    return this.takeBack(this.deps.rows.listAllOpen());
  }

  /** A tab whose host is gone stays closed until its first use. */
  private async takeBack(rows: readonly TabRow[]): Promise<void> {
    if (rows.every((row) => this.sessions.has(row.id))) return;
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

  /** The cards the project's open tabs wait on, oldest first. */
  async cards(projectId: ProjectId): Promise<AnswerableCard[]> {
    this.cwdOf(projectId);
    const tabIds = this.deps.rows.listOpen(projectId).map(({ id }) => id);
    return this.dialogs.list(projectId, tabIds);
  }

  /** Drops the tab's cards whose dialog ended while no server listened. */
  refreshCards(tabId: TerminalTabId): Promise<void> {
    return this.dialogs.refresh(tabId);
  }

  /** The cards the tab waits on, oldest first, as this server knows them. */
  openCards(tabId: TerminalTabId): AnswerableCard[] {
    return this.deps.cards.listOpenOf(tabId).map(({ card }) => card);
  }

  /** Undefined when no tab has this card. */
  answerCard(cardId: CardId, answer: CardAnswer): Promise<AnswerCardResponse | undefined> {
    return this.dialogs.answer(cardId, answer);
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
      const { resumeId, fork } = request;
      if (fork && resumeId === undefined) throw badRequest("A fork needs the session to copy.");
      const source = resumeId === undefined ? undefined : await this.savedFile(cwd, resumeId);
      const file = fork ? undefined : source;
      // Resuming a session an open tab shows gives that tab, not a second writer.
      const shown = file === undefined ? undefined : this.openTabOf(projectId, file);
      if (shown !== undefined) return this.toTab(shown);
      const now = this.deps.now();
      const id = randomUUID();
      this.deps.rows.insert({
        id,
        requestId: request.requestId,
        projectId,
        cwd,
        sessionFile: file,
        resumed: file !== undefined,
        title: NEW_TAB_TITLE,
        model: undefined,
        thinking: undefined,
        createdAt: now,
        lastActiveAt: now,
      });
      try {
        await this.lock(id, () => this.open(this.require(id), fork ? source : undefined));
      } catch (error) {
        // Without its row, a retry of the request opens the tab.
        this.deps.rows.remove(id);
        throw error;
      }
      return this.toTab(this.require(id));
    });
  }

  /** The sessions pi saved for the project's checkout, newest first. */
  async history(projectId: ProjectId): Promise<TerminalHistoryEntry[]> {
    const sessions = await this.savedSessions(this.cwdOf(projectId));
    return sessions.map((session) => {
      const tab = this.openTabOf(projectId, session.file);
      // A tab that writes the session holds its lock itself.
      const own = tab !== undefined && this.sessions.get(tab.id)?.readOnly === undefined;
      return {
        resumeId: basename(session.file),
        ...(session.name === undefined ? {} : { name: session.name }),
        firstMessage: session.firstMessage,
        messageCount: session.messageCount,
        modifiedAt: Date.parse(session.modifiedAt),
        ...(session.busy === undefined || own ? {} : { busy: holderView(session.busy) }),
        ...(tab === undefined ? {} : { openTabId: tab.id }),
      };
    });
  }

  /** The harness's commands for the tab's session, then the built-ins. */
  async commands(tabId: TerminalTabId): Promise<TerminalCommand[]> {
    await this.live(tabId);
    const { commands } = await this.openSession(tabId).connection.request("session.commands", {
      sessionKey: terminalThreadId(tabId),
    });
    return [
      ...commands.map(({ name, description, source }) => ({
        source: source === "extension" ? ("harness" as const) : source,
        name,
        ...(description === undefined ? {} : { description }),
      })),
      ...TERMINAL_BUILTIN_COMMANDS,
    ];
  }

  /** Switches the model and keeps it on the tab, with the thinking level pi clamped to it. */
  async setModel(tabId: TerminalTabId, model: ModelRef): Promise<TerminalTab> {
    await this.live(tabId);
    const { thinking } = await this.openSession(tabId)
      .connection.request("session.setModel", {
        sessionKey: terminalThreadId(tabId),
        model: { provider: model.provider, modelId: model.id },
      })
      .catch((error: unknown) => {
        if (error instanceof ProtocolError && error.code === HOST_ERROR.unknownModel) {
          throw badRequest(`pi has no model ${model.provider}/${model.id}.`);
        }
        throw error;
      });
    return this.keep(tabId, { model, thinking });
  }

  /** Sets the thinking level and keeps the one pi clamped it to. */
  async setThinking(tabId: TerminalTabId, requested: string): Promise<TerminalTab> {
    const wanted = ThinkingLevel.safeParse(requested);
    if (!wanted.success) throw badRequest(`pi has no thinking level "${requested}".`);
    await this.live(tabId);
    const { level } = await this.openSession(tabId).connection.request("session.setThinking", {
      sessionKey: terminalThreadId(tabId),
      level: wanted.data,
    });
    return this.keep(tabId, { thinking: level });
  }

  /** Answers once the compaction finished. In the tab's lock: pi refuses a message during it. */
  async compact(tabId: TerminalTabId, requestId: string): Promise<void> {
    await this.live(tabId);
    await this.lock(tabId, async () => {
      const { session, connection } = this.openSession(tabId);
      // pi would stop the turn to compact.
      if (session.running) throw conflict("The tab is running. Compact when it is done.");
      await connection
        .request("session.compact", { sessionKey: terminalThreadId(tabId), requestId })
        .catch((error: unknown) => {
          throw error instanceof ProtocolError ? conflict(error.message) : error;
        });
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
      this.deps.cards.removeAll(tabId);
      this.notify(tabId, { kind: "state" });
    });
  }

  /** The tab's session, opened first when needed. A read-only one is tried again: it may be free. */
  async live(tabId: TerminalTabId): Promise<TabSession> {
    const usable = () => {
      const session = this.sessions.get(tabId);
      return session?.readOnly === undefined ? session : undefined;
    };
    return (
      usable() ??
      this.lock(tabId, async () => usable() ?? this.open(this.require(tabId), undefined))
    );
  }

  private async open(row: TabRow, forkFrom: string | undefined): Promise<TabSession> {
    const hosts = await this.deps.hosts();
    const holder = hosts.hostFor(terminalThreadId(row.id));
    const session =
      holder === undefined
        ? await this.openOnHost(row, hosts, forkFrom)
        : await this.reattach(row, holder);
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

  private async openOnHost(
    row: TabRow,
    hosts: HostManager,
    forkFrom: string | undefined,
  ): Promise<TabSession> {
    let session = this.register(row, await this.entriesOf(row));
    try {
      const result = await this.requestOpen(row, hosts, forkFrom);
      if ("holder" in result) {
        // Another writer has the file: show it, with no host session.
        session.unregister();
        session.readOnly = result.holder;
        session.onStatus("idle");
        return session;
      }
      const { host, opened } = result;
      if (forkFrom !== undefined) {
        // The history is the copy pi just wrote. Nothing runs yet, so no event is missed.
        const { entries } = await readSessionFile(opened.file);
        session.unregister();
        session = this.register(row, entries);
      }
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

  private async requestOpen(row: TabRow, hosts: HostManager, forkFrom: string | undefined) {
    const sessionKey = terminalThreadId(row.id);
    const deny = this.deps.denyList();
    const level = ThinkingLevel.safeParse(row.thinking);
    /** The tab's own picks win over pi's defaults, until pi no longer knows the model. */
    let picks = row.model !== undefined;
    for (;;) {
      const host = await hosts.acquire("interactive", sessionKey);
      try {
        const opened = await host.connection.request("session.open", {
          sessionKey,
          requestId: randomUUID(),
          role: "terminal",
          cwd: row.cwd,
          canopyTools: [],
          // pi takes no lock, so a file from History is also checked for a running `pi`.
          checkTerminalPi: row.resumed,
          ...(row.sessionFile === undefined ? {} : { file: row.sessionFile }),
          ...(forkFrom === undefined ? {} : { forkFrom }),
          ...(deny === undefined
            ? {}
            : { deny: deny.map(({ name, reason }) => ({ name, reason })) }),
          ...(picks && row.model !== undefined
            ? { model: { provider: row.model.provider, modelId: row.model.id } }
            : {}),
          ...(picks && level.success ? { thinking: level.data } : {}),
        });
        return { host, opened };
      } catch (error) {
        hosts.releaseSession(sessionKey);
        if (!(error instanceof ProtocolError)) throw error;
        if (picks && error.code === HOST_ERROR.unknownModel) {
          this.deps.log.warn({ tabId: row.id, model: row.model }, "terminal tab's model is gone");
          picks = false;
          continue;
        }
        if (error.code !== HOST_ERROR.locked) throw error;
        const holder = holderOf(error);
        // The lock can be the tab's own, left by the host that just died.
        const left = (this.lostAt.get(row.id) ?? -Infinity) + DEAD_LOCK_MS - Date.now();
        if (holder.by !== "canopy" || left <= 0) return { holder };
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
      dialog: (request, signal) => this.dialogs.hold(row.id, request, signal),
      lost: (reason) => {
        this.lostAt.set(row.id, Date.now());
        // A host that only lost its connection still holds the dialogs.
        if (reason === "exited") {
          this.deps.cards.withdrawAll(row.id);
          this.notify(row.id, { kind: "state" });
        }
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

  private async savedSessions(cwd: string) {
    const hosts = await this.deps.hosts();
    // Any interactive host can list; the key only reserves it for the call.
    const key = `terminal-history:${randomUUID()}`;
    const host = await hosts.acquire("interactive", key);
    try {
      return (await host.connection.request("sessions.list", { cwd })).sessions;
    } finally {
      hosts.releaseSession(key);
    }
  }

  /**
   * The session file a `resumeId` names. The id is a file name in pi's folder for `cwd`, and only a
   * file pi lists there counts, so no path in an id reaches the disk. A link out of the folder is
   * refused too.
   */
  private async savedFile(cwd: string, resumeId: string): Promise<string> {
    const sessions = await this.savedSessions(cwd);
    const file = sessions.find((session) => basename(session.file) === resumeId)?.file;
    if (file !== undefined) {
      const [real, folder] = await Promise.all([realpath(file), realpath(dirname(file))]);
      if (real === join(folder, basename(file))) return file;
    }
    throw notFound("This project has no such saved session.");
  }

  private openTabOf(projectId: ProjectId, file: string): TabRow | undefined {
    return this.deps.rows.listOpen(projectId).find((row) => row.sessionFile === file);
  }

  private keep(tabId: TerminalTabId, picks: Pick<TabUpdate, "model" | "thinking">): TerminalTab {
    this.deps.rows.update(tabId, picks);
    this.notify(tabId, { kind: "state" });
    return this.toTab(this.require(tabId));
  }

  private openSession(tabId: TerminalTabId) {
    this.require(tabId);
    const session = this.sessions.get(tabId);
    if (session?.readOnly !== undefined) throw conflict(READ_ONLY);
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
      ...(row.sessionFile === undefined ? {} : { resumeId: basename(row.sessionFile) }),
      status: row.closedAt === undefined ? (session?.status ?? "idle") : "closed",
      ...(row.model === undefined ? {} : { model: row.model }),
      ...(row.thinking === undefined ? {} : { thinking: row.thinking }),
      ...(session?.readOnly === undefined ? {} : { readOnly: { holder: session.readOnly } }),
      createdAt: row.createdAt,
      lastActiveAt: row.lastActiveAt,
    };
  }
}
