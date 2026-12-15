/**
 * Terminal tabs (option1-rewrite.md, "Terminal tab"): plain pi sessions in a project's checkout,
 * outside any tree. Each tab is one session on the `interactive` host, keyed by the tab id, with
 * its session file in pi's default folder for the cwd so a `pi` in a terminal can resume it. No
 * thread or tree row is created.
 *
 * A tab whose session is not open (a fresh server, a lost host) opens it again on first use: a
 * host that still has it is reattached, else the session file is resumed.
 */
import { randomUUID } from "node:crypto";
import { isAbsolute } from "node:path";
import { ProtocolError } from "@pi-canopy/host/protocol/connection";
import { HOST_ERROR } from "@pi-canopy/host/protocol/messages";
import { readSessionFile } from "@pi-canopy/host/protocol/read-session";
import { RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import type { Card, CardAnswer } from "@pi-canopy/shared/engine/cards";
import type { ModelRef, ThinkingLevel } from "@pi-canopy/shared/threads/run-settings";
import {
  type CreateTerminalTabRequest,
  TERMINAL_BUILTIN_COMMANDS,
  type TerminalCommand,
  type TerminalHistoryEntry,
  type TerminalModel,
  type TerminalSendRequest,
  type TerminalSessionHolder,
  TerminalSessionHolderSchema,
  type TerminalTab,
  TERMINAL_CARDS_DOC as CARDS_DOC,
} from "@pi-canopy/shared/terminal/terminal-api";
import type { DenyEntry } from "@pi-canopy/host/protocol/deny-defaults";
import { z } from "zod";
import type { Logger } from "pino";
import type { CardRow } from "@/features/engine/cards/card-rows";
import { type Cards, dialogValue, resumeText } from "@/features/engine/cards/cards";
import type { HostManager } from "@/features/engine/hosts/host-manager";
import type { SessionRouter } from "@/features/engine/hosts/session-router";
import type { PiThreadView } from "@/features/engine/live/live-doc";
import type { Store } from "@/features/store/open-store";
import { createKeyedLock } from "@/lib/keyed-lock";
import { type TabRow, TabRows } from "./terminal-tab-rows";
import { TerminalSession } from "./terminal-session";

/** A tab's view: the session transcript plus the open cards its session waits on. */
export interface TerminalView extends PiThreadView {
  docs: PiThreadView["docs"] & { [CARDS_DOC]: { cards: Card[] } };
}

const NEW_TAB_TITLE = "New tab";
const TITLE_MAX = 60;

/** A `locked` refusal's data from the host. */
const LockedDataSchema = z.object({ holder: TerminalSessionHolderSchema });

/** Who holds a file the host refused as `locked`; a host without the data means canopy's lock. */
function holderOf(error: ProtocolError): TerminalSessionHolder {
  const parsed = LockedDataSchema.safeParse(error.data);
  return parsed.success ? parsed.data.holder : { by: "canopy" };
}

const READ_ONLY = "the tab is read-only while another pi has its session: fork it into a new tab";

/** A request the tab cannot serve, with the HTTP status the route answers. */
export class TerminalRefusal extends Error {
  override readonly name = "TerminalRefusal";
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

export interface TerminalTabsOptions {
  store: Store;
  router: SessionRouter;
  cards: Cards;
  hosts: () => Promise<HostManager>;
  /** Settings' deny-list for interactive hosts; omit for the host's defaults. */
  denyList?: () => DenyEntry[];
  /** The project's checkout, or undefined for an unknown or removed project. */
  projectCwd: (projectId: string) => string | undefined;
  log: Pick<Logger, "info" | "warn">;
  now?: () => number;
}

function titleFrom(text: string): string {
  const line = text.trim().split("\n")[0]?.trim() ?? "";
  return line.length > TITLE_MAX ? `${line.slice(0, TITLE_MAX - 1)}…` : line;
}

export class TerminalTabs {
  private readonly rows: TabRows;
  private readonly sessions = new Map<string, TerminalSession>();
  /** Per tab, across the sessions it opens: a reopen or a close tells the same watchers. */
  private readonly watchers = new Map<string, Set<() => void>>();
  /** One open, send or close at a time per tab. */
  private readonly lock = createKeyedLock();
  /** A forked tab's source file, until its first open copies it. */
  private readonly forkSources = new Map<string, string>();
  private readonly now: () => number;

  constructor(private readonly options: TerminalTabsOptions) {
    this.rows = new TabRows(options.store);
    this.now = options.now ?? Date.now;
    options.cards.setResumer("terminal", (row, answer) => this.resume(row, answer));
    options.cards.onChange((card) => {
      if (card.owner.type === "terminal") this.notify(card.owner.tabId);
    });
  }

  list(projectId: string): TerminalTab[] {
    return this.rows.listOpen(projectId).map((row) => this.toTab(row));
  }

  /**
   * Calls `onChange` after the tab's view changes, its session reopens, or the tab closes, until
   * the returned function runs.
   */
  watch(tabId: string, onChange: () => void): () => void {
    const set = this.watchers.get(tabId) ?? new Set();
    this.watchers.set(tabId, set);
    set.add(onChange);
    return () => {
      set.delete(onChange);
      if (set.size === 0 && this.watchers.get(tabId) === set) this.watchers.delete(tabId);
    };
  }

  /**
   * The transcript of the tab's current or last session with the cards it waits on; undefined
   * before a session opened.
   */
  view(tabId: string): TerminalView | undefined {
    const view = this.sessions.get(tabId)?.view();
    const row = this.rows.get(tabId);
    if (view === undefined || row === undefined) return undefined;
    return {
      ...view,
      docs: {
        ...view.docs,
        [CARDS_DOC]: { cards: this.options.cards.openInTab(row.projectId, tabId) },
      },
    };
  }

  /** An open tab, or undefined. */
  get(tabId: string): TerminalTab | undefined {
    const row = this.rows.get(tabId);
    return row === undefined || row.closedAt !== undefined ? undefined : this.toTab(row);
  }

  async create(projectId: string, request: CreateTerminalTabRequest): Promise<TerminalTab> {
    const earlier = this.rows.byRequest(request.requestId);
    if (earlier !== undefined) {
      if (earlier.projectId !== projectId) {
        throw new TerminalRefusal(409, "requestId already created a tab in another project");
      }
      return this.toTab(earlier);
    }
    const cwd = this.options.projectCwd(projectId);
    if (cwd === undefined) throw new TerminalRefusal(404, `no project ${projectId}`);
    const source = request.resumeFile;
    if (request.fork && source === undefined) {
      throw new TerminalRefusal(400, "fork needs resumeFile: the session to copy");
    }
    if (source !== undefined) {
      await this.checkResumable(source, cwd);
      // Resuming a file a tab already shows gives that tab, not a second writer.
      const open = request.fork ? undefined : this.openTabFor(projectId, source);
      if (open !== undefined) return this.toTab(open);
    }

    const now = this.now();
    const id = `tt_${randomUUID()}`;
    if (request.fork && source !== undefined) this.forkSources.set(id, source);
    const row = this.rows.insert({
      id,
      requestId: request.requestId,
      projectId,
      cwd,
      sessionFile: request.fork ? undefined : source,
      resumed: !request.fork && source !== undefined,
      title: NEW_TAB_TITLE,
      model: undefined,
      thinking: undefined,
      createdAt: now,
      lastActiveAt: now,
    });
    try {
      await this.live(row.id);
    } catch (error) {
      this.rows.update(row.id, { closedAt: this.now() });
      throw error;
    } finally {
      this.forkSources.delete(row.id);
    }
    return this.toTab(this.require(row.id));
  }

  /**
   * History: the sessions in pi's folder for the project's checkout, newest first, with who else
   * writes each and the open tab showing it.
   */
  async history(projectId: string): Promise<TerminalHistoryEntry[]> {
    const cwd = this.options.projectCwd(projectId);
    if (cwd === undefined) throw new TerminalRefusal(404, `no project ${projectId}`);
    const hosts = await this.options.hosts();
    // Any interactive host can list; the key only reserves it for the call.
    const key = `history:${randomUUID()}`;
    const host = await hosts.acquire("interactive", key);
    try {
      const { sessions } = await host.connection.request("sessions.list", { cwd });
      return sessions.map((session) => {
        const tab = this.openTabFor(projectId, session.file);
        return {
          file: session.file,
          ...(session.name === undefined ? {} : { name: session.name }),
          firstMessage: session.firstMessage,
          messageCount: session.messageCount,
          modifiedAt: session.modifiedAt,
          // This server's own tab holds the lock: not another writer.
          ...(session.busy === undefined || tab !== undefined ? {} : { busy: session.busy }),
          ...(tab === undefined ? {} : { openTabId: tab.id }),
        };
      });
    } finally {
      hosts.releaseSession(key);
    }
  }

  private openTabFor(projectId: string, file: string): TabRow | undefined {
    return this.rows.listOpen(projectId).find((row) => row.sessionFile === file);
  }

  async send(tabId: string, request: TerminalSendRequest): Promise<void> {
    const session = await this.live(tabId);
    if (session.readOnly !== undefined) throw new TerminalRefusal(409, READ_ONLY);
    if (!session.firstSend(request.requestId)) return;
    const { host } = session;
    if (host === undefined) throw new TerminalRefusal(409, "the tab's session is not open");
    if (request.mode === "prompt" && session.status === "running") {
      session.forgetSend(request.requestId);
      throw new TerminalRefusal(409, "the tab is running: steer or follow up instead");
    }
    const method = {
      prompt: "session.prompt",
      steer: "session.steer",
      followUp: "session.followUp",
    } as const satisfies Record<TerminalSendRequest["mode"], string>;
    try {
      await host.connection.request(method[request.mode], {
        sessionKey: tabId,
        requestId: request.requestId,
        text: request.text,
        images: request.images.map(({ mimeType, data }) => ({ mimeType, data })),
      });
    } catch (error) {
      session.forgetSend(request.requestId);
      throw error;
    }
    const row = this.require(tabId);
    const title = row.title === NEW_TAB_TITLE ? titleFrom(request.text) : "";
    this.rows.update(tabId, {
      lastActiveAt: this.now(),
      ...(title === "" ? {} : { title }),
    });
  }

  async abort(tabId: string): Promise<void> {
    this.require(tabId);
    const session = this.sessions.get(tabId);
    // Nothing runs in a tab whose session is not open.
    if (session?.host === undefined || session.ended) return;
    // The user stopped the run: what it asked no longer needs an answer.
    this.options.cards.withdraw(tabId);
    await session.host.connection.request("session.abort", { sessionKey: tabId });
  }

  /** Closes the session and the tab. The session file stays, for History. Idempotent. */
  async close(tabId: string, requestId: string): Promise<void> {
    const row = this.rows.get(tabId);
    if (row === undefined) throw new TerminalRefusal(404, `no terminal tab ${tabId}`);
    if (row.closedAt !== undefined) return;
    await this.lock(tabId, async () => {
      const session = this.sessions.get(tabId);
      if (session !== undefined) {
        session.ended = true;
        session.unregister();
        if (session.host !== undefined) {
          await session.host.connection
            .request("session.close", { sessionKey: tabId, requestId })
            .catch((error: unknown) => {
              // Unknown session: the host already closed it.
              if (!(error instanceof ProtocolError && error.code === HOST_ERROR.unknownSession)) {
                throw error;
              }
            });
          (await this.options.hosts()).releaseSession(tabId);
        }
        session.onStatus("closed");
      }
      this.options.cards.withdraw(tabId);
      this.rows.update(tabId, { closedAt: this.now() });
      this.sessions.delete(tabId);
      this.notify(tabId);
    });
  }

  /** Compacts the session's context. pi's refusals ("Nothing to compact") come back as 409. */
  async compact(tabId: string, requestId: string): Promise<void> {
    const host = await this.openHost(tabId);
    await host.connection
      .request("session.compact", { sessionKey: tabId, requestId })
      .catch((error: unknown) => {
        if (error instanceof ProtocolError && error.code !== HOST_ERROR.unknownSession) {
          throw new TerminalRefusal(409, error.message);
        }
        throw error;
      });
  }

  /** pi's `get_commands` for the tab's session, then the TUI built-ins. */
  async commands(tabId: string): Promise<TerminalCommand[]> {
    const host = await this.openHost(tabId);
    const { commands } = await host.connection.request("session.commands", { sessionKey: tabId });
    return [...commands, ...TERMINAL_BUILTIN_COMMANDS];
  }

  async models(tabId: string): Promise<TerminalModel[]> {
    const host = await this.openHost(tabId);
    const { models } = await host.connection.request("models.list", { sessionKey: tabId });
    return models.map(({ modelId, ...model }) => ({ ...model, id: modelId }));
  }

  /** Switches the session's model and keeps it on the tab, with the level pi clamped to it. */
  async setModel(tabId: string, model: ModelRef): Promise<TerminalTab> {
    const host = await this.openHost(tabId);
    const { thinking } = await host.connection
      .request("session.setModel", {
        sessionKey: tabId,
        model: { provider: model.provider, modelId: model.id },
      })
      .catch((error: unknown) => {
        if (error instanceof ProtocolError && error.code === HOST_ERROR.unknownModel) {
          throw new TerminalRefusal(400, `no model ${model.provider}/${model.id}`);
        }
        throw error;
      });
    this.rows.update(tabId, { model, thinking });
    this.notify(tabId);
    return this.toTab(this.require(tabId));
  }

  /** Sets the session's thinking level and keeps the clamped level on the tab. */
  async setThinking(tabId: string, requested: ThinkingLevel): Promise<TerminalTab> {
    const host = await this.openHost(tabId);
    const { level } = await host.connection.request("session.setThinking", {
      sessionKey: tabId,
      level: requested,
    });
    this.rows.update(tabId, { thinking: level });
    this.notify(tabId);
    return this.toTab(this.require(tabId));
  }

  private async openHost(tabId: string) {
    const { host, readOnly } = await this.live(tabId);
    if (readOnly !== undefined) throw new TerminalRefusal(409, READ_ONLY);
    if (host === undefined) throw new TerminalRefusal(409, "the tab's session is not open");
    return host;
  }

  /**
   * A card answered after its hold: a host still waiting on the dialog takes the answer (the
   * server restarted under it); otherwise the answer goes to the tab as a new message.
   */
  private async resume(row: CardRow, answer: CardAnswer): Promise<boolean> {
    const { owner } = row.card;
    if (owner.type !== "terminal" || this.get(owner.tabId) === undefined) return false;
    const host = (await this.options.hosts()).hostFor(owner.tabId);
    if (row.dialogId !== undefined && host !== undefined) {
      const { delivered } = await host.connection.request("dialog.answer", {
        dialogId: row.dialogId,
        answer: dialogValue(answer),
      });
      if (delivered) return true;
    }
    const session = await this.live(owner.tabId);
    await this.send(owner.tabId, {
      requestId: RequestIdSchema.parse(`card:${row.card.id}:resume`),
      mode: session.status === "running" ? "followUp" : "prompt",
      text: resumeText(row.card, answer),
      images: [],
    });
    return false;
  }

  private notify(tabId: string): void {
    for (const onChange of this.watchers.get(tabId) ?? []) onChange();
  }

  /** The tab's open session, opening it first when needed. */
  async live(tabId: string): Promise<TerminalSession> {
    const current = this.sessions.get(tabId);
    if (current !== undefined && !current.ended) return current;
    return this.lock(tabId, async () => {
      const again = this.sessions.get(tabId);
      if (again !== undefined && !again.ended) return again;
      return this.open(this.require(tabId));
    });
  }

  private async open(row: TabRow): Promise<TerminalSession> {
    const hosts = await this.options.hosts();
    const session = new TerminalSession(row.id, row.n, undefined);
    session.unregister = this.options.router.register(row.id, {
      event: (event) => session.onEvent(event),
      status: (status) => session.onStatus(status),
      dialog: (request, signal) =>
        this.options.cards.dialog(
          { type: "terminal", projectId: row.projectId, tabId: row.id },
          request,
          signal,
        ),
      lost: () => {
        session.lost();
        session.unregister();
      },
    });
    try {
      const reattached = hosts.hostFor(row.id);
      const host = reattached ?? (await hosts.acquire("interactive", row.id));
      session.host = host;
      if (reattached !== undefined) {
        // The host kept the session across a server restart: rebuild from the file, then replay
        // the run state the file lacks.
        if (row.sessionFile !== undefined)
          session.doc.addFile(await readSessionFile(row.sessionFile));
        const { events } = await host.connection.request("session.replay", {
          sessionKey: row.id,
          sinceSeq: 0,
        });
        for (const event of events) session.onEvent(event);
        session.onStatus("idle");
      } else {
        if (row.sessionFile !== undefined)
          session.doc.addFile(await readSessionFile(row.sessionFile));
        const forkFrom = row.sessionFile === undefined ? this.forkSources.get(row.id) : undefined;
        const at = this.now();
        const request = (picks: boolean) =>
          host.connection.request("session.open", {
            sessionKey: row.id,
            requestId: `${row.id}:open:${at}:${picks ? "picks" : "defaults"}`,
            role: "terminal",
            cwd: row.cwd,
            ...(row.sessionFile === undefined ? {} : { file: row.sessionFile }),
            ...(forkFrom === undefined ? {} : { forkFrom }),
            ...(this.options.denyList === undefined ? {} : { deny: this.options.denyList() }),
            // A file from History may be a terminal pi's; a tab's own file is checked by lock only.
            checkTerminalPi: row.resumed,
            // The tab's picks win over the file's last model change and pi's defaults.
            ...(picks && row.model !== undefined
              ? { model: { provider: row.model.provider, modelId: row.model.id } }
              : {}),
            ...(picks && row.thinking !== undefined ? { thinking: row.thinking } : {}),
          });
        const opened = await request(true)
          .catch((error: unknown) => {
            // The model was removed since the tab picked it: open on the file's or pi's default.
            if (error instanceof ProtocolError && error.code === HOST_ERROR.unknownModel) {
              this.options.log.warn({ tabId: row.id, model: row.model }, "tab model gone");
              return request(false);
            }
            throw error;
          })
          .catch((error: unknown) => {
            hosts.releaseSession(row.id);
            throw error;
          })
          .catch((error: unknown) => {
            if (error instanceof ProtocolError && error.code === HOST_ERROR.locked) {
              return holderOf(error);
            }
            throw error;
          });
        if (!("file" in opened)) {
          // Another writer has the file: show it read-only, with no host session.
          session.host = undefined;
          session.readOnly = opened;
          session.unregister();
          session.onStatus("idle");
          this.sessions.set(row.id, session);
          this.notify(row.id);
          return session;
        }
        // A fork's transcript is the copy pi just wrote.
        if (forkFrom !== undefined) session.doc.addFile(await readSessionFile(opened.file));
        for (const warning of opened.warnings) {
          this.options.log.warn({ tabId: row.id, warning }, "terminal session warning");
        }
        const { model, thinking } = opened.current;
        this.rows.update(row.id, {
          sessionFile: opened.file,
          model: model === undefined ? undefined : { provider: model.provider, id: model.modelId },
          thinking,
        });
        if (session.status === "opening") session.onStatus("idle");
      }
    } catch (error) {
      session.unregister();
      throw error;
    }
    this.sessions.set(row.id, session);
    session.subscribe(() => this.notify(row.id));
    this.notify(row.id);
    return session;
  }

  /** A resumed file must be a pi session for this project's checkout. */
  private async checkResumable(file: string, cwd: string): Promise<void> {
    if (!isAbsolute(file) || !file.endsWith(".jsonl")) {
      throw new TerminalRefusal(400, "resumeFile must be an absolute .jsonl path");
    }
    const contents = await readSessionFile(file).catch(() => undefined);
    if (contents?.header === undefined) {
      throw new TerminalRefusal(404, `no pi session at ${file}`);
    }
    if (contents.header.cwd !== cwd) {
      throw new TerminalRefusal(400, "the session belongs to another folder");
    }
  }

  private require(tabId: string): TabRow {
    const row = this.rows.get(tabId);
    if (row === undefined || row.closedAt !== undefined) {
      throw new TerminalRefusal(404, `no terminal tab ${tabId}`);
    }
    return row;
  }

  private toTab(row: TabRow): TerminalTab {
    const session = this.sessions.get(row.id);
    return {
      id: row.id,
      projectId: row.projectId,
      cwd: row.cwd,
      title: row.title,
      ...(row.sessionFile === undefined ? {} : { sessionFile: row.sessionFile }),
      status: session === undefined || session.ended ? "idle" : session.status,
      ...(row.model === undefined ? {} : { model: row.model }),
      ...(row.thinking === undefined ? {} : { thinking: row.thinking }),
      ...(session?.readOnly === undefined ? {} : { readOnly: { holder: session.readOnly } }),
      createdAt: row.createdAt,
      lastActiveAt: row.lastActiveAt,
    };
  }
}
