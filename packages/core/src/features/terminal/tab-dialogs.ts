/**
 * The extension dialogs of Terminal tabs as cards (F130). The host holds a dialog, also while this
 * server is down, and ends it on its own when the hold runs out. So the host decides which cards are
 * open: listing them asks it.
 */
import { isLostConnection } from "@pi-canopy/host/protocol/connection";
import type { DialogRequest } from "@pi-canopy/host/protocol/messages";
import type { AnswerableCard, CardAnswer, CardId } from "@pi-canopy/shared/cards/cards";
import type { AnswerCardResponse } from "@pi-canopy/shared/cards/project-cards";
import type { ProjectId } from "@pi-canopy/shared/keys";
import { type TerminalTabId, terminalThreadId } from "@pi-canopy/shared/terminal/terminal-tab";
import type { Logger } from "pino";
import { askOf, dialogAnswer } from "@/features/harness/pi/asks/dialog-asks";
import type { HostClient } from "@/features/harness/pi/hosts/host-client";
import { SessionIdSchema, TurnIdSchema } from "@/features/harness/port/ids";
import { answerText, badRequest, conflict, misfit } from "@/features/trees/cards/answer-card";
import { promptOf } from "@/features/trees/cards/harness-cards";
import { createKeyedLock } from "@/lib/keyed-lock";
import type { TabCard, TabCards } from "./tab-cards";

const WITHDRAWN = "This question was withdrawn.";

export class TabDialogs {
  /** Per dialog: its end waits for an answer on its way, which may be what ended it. */
  private readonly lock = createKeyedLock();

  constructor(
    private readonly deps: {
      readonly cards: TabCards;
      /** The host that has the tab's session, if any. */
      readonly hostOf: (tabId: TerminalTabId) => Promise<HostClient | undefined>;
      /** The tab's open cards may differ. */
      readonly changed: (tabId: TerminalTabId) => void;
      readonly log: Pick<Logger, "warn">;
    },
  ) {}

  /**
   * Shows the dialog and keeps the host's request open until the host ends it. The answer goes as
   * `dialog.answer`, whose reply says whether the dialog still waited. A lost connection does not
   * end the dialog: the card stays for the next server.
   */
  async hold(
    tabId: TerminalTabId,
    dialog: DialogRequest,
    signal: AbortSignal,
  ): Promise<{ answer: null }> {
    if (signal.aborted || !this.show(tabId, dialog)) return { answer: null };
    await new Promise<void>((resolve) => {
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
    await this.withdraw(tabId, dialog.dialogId);
    return { answer: null };
  }

  /** The open cards of `tabIds`, the project's open tabs, oldest first. */
  async list(projectId: ProjectId, tabIds: readonly TerminalTabId[]): Promise<AnswerableCard[]> {
    const before = this.deps.cards.listOpen(projectId);
    await Promise.all(
      tabIds.map((tabId) =>
        this.sync(
          tabId,
          before.filter((card) => card.tabId === tabId),
        ),
      ),
    );
    return this.deps.cards.listOpen(projectId).map(({ card }) => card);
  }

  /** Makes the cards of one tab match the dialogs its host holds. */
  async refresh(tabId: TerminalTabId): Promise<void> {
    await this.sync(tabId, this.deps.cards.listOpenOf(tabId));
  }

  /** Undefined when no tab has this card. */
  async answer(cardId: CardId, answer: CardAnswer): Promise<AnswerCardResponse | undefined> {
    const dialogId = this.deps.cards.get(cardId)?.dialog.dialogId;
    if (dialogId === undefined) return undefined;
    return this.lock(dialogId, async () => {
      const found = this.deps.cards.get(cardId);
      if (found === undefined || found.state.kind === "withdrawn") throw conflict(WITHDRAWN);
      if (found.state.kind === "answered") return { answer: found.state.answer, delivery: "now" };
      const problem = misfit(found.card, answer);
      if (problem !== undefined) throw badRequest(problem);
      if (!(await this.deliver(found, answer))) {
        this.deps.cards.withdraw(dialogId);
        this.deps.changed(found.tabId);
        throw conflict(WITHDRAWN);
      }
      // The tab can close while the host takes the answer.
      if (!this.deps.cards.answer(cardId, answer)) throw conflict(WITHDRAWN);
      this.deps.changed(found.tabId);
      return { answer, delivery: "now" };
    });
  }

  private withdraw(tabId: TerminalTabId, dialogId: string): Promise<void> {
    return this.lock(dialogId, async () => {
      this.deps.cards.withdraw(dialogId);
      this.deps.changed(tabId);
    });
  }

  /** False when the dialog cannot be a card. */
  private show(tabId: TerminalTabId, dialog: DialogRequest): boolean {
    if (dialog.kind === "custom") {
      this.deps.log.warn({ tabId, title: dialog.title }, "custom extension dialog refused");
      return false;
    }
    // Only the question and the options are used: a command's dialog has no turn.
    const ask = askOf({
      dialog,
      sessionId: SessionIdSchema.parse(terminalThreadId(tabId)),
      turnId: TurnIdSchema.parse(dialog.dialogId),
    });
    this.deps.cards.open({ tabId, dialog, prompt: promptOf(ask) });
    this.deps.changed(tabId);
    return true;
  }

  /** Makes the tab's cards match the dialogs its host holds. `before`: its cards open until now. */
  private async sync(tabId: TerminalTabId, before: readonly TabCard[]): Promise<void> {
    const host = await this.deps.hostOf(tabId);
    if (host === undefined) {
      for (const { dialog } of before) this.deps.cards.withdraw(dialog.dialogId);
      if (before.length > 0) this.deps.changed(tabId);
      return;
    }
    try {
      const { dialogs } = await host.connection.request("session.replay", {
        sessionKey: terminalThreadId(tabId),
        sinceSeq: Number.MAX_SAFE_INTEGER,
      });
      // A host of an older release does not say.
      if (dialogs === undefined) return;
      for (const dialog of dialogs) this.show(tabId, dialog);
      const waiting = new Set(dialogs.map(({ dialogId }) => dialogId));
      for (const { dialog } of before) {
        if (waiting.has(dialog.dialogId)) continue;
        await this.withdraw(tabId, dialog.dialogId);
      }
    } catch (error) {
      // A session still opening has no replay, but its extensions can ask already.
      this.deps.log.warn({ err: error, tabId }, "terminal tab's dialogs were not read");
    }
  }

  private async deliver({ tabId, card, dialog }: TabCard, answer: CardAnswer): Promise<boolean> {
    const host = await this.deps.hostOf(tabId);
    if (host === undefined) return false;
    const text = answer.kind === "reject" ? null : answerText(card, answer);
    try {
      const { delivered } = await host.connection.request("dialog.answer", {
        dialogId: dialog.dialogId,
        answer: dialogAnswer(dialog, text),
      });
      return delivered;
    } catch (error) {
      if (isLostConnection(error)) throw conflict("The tab's session went away. Try again.");
      throw error;
    }
  }
}
