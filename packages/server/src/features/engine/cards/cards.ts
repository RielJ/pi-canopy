/**
 * Cards (option1-rewrite.md "Cards", D3): what a session asks the user, from an extension dialog or
 * from canopy's own tools. The card is stored first, then the session holds for `holdMs`. An answer
 * within the hold goes straight to the waiting session. After the hold the session has parked; the
 * card stays open, and a later answer goes to the owner's resumer, which delivers it to a host still
 * waiting on the dialog or starts a new prompt with it. The user can always reject.
 */
import type { HostToServer, ParamsOut } from "@pi-canopy/host/protocol/messages";
import {
  type AnswerCardRequest,
  type AnswerCardResponse,
  answerFits,
  type Card,
  type CardAnswer,
  CARD_MAX_OPTIONS,
  CARD_TEXT_MAX,
  type CardOwner,
  type CardPrompt,
} from "@pi-canopy/shared/engine/cards";
import type { Logger } from "pino";
import type { Store } from "@/features/store/open-store";
import { createKeyedLock } from "@/lib/keyed-lock";
import { type CardRow, CardRows } from "./card-rows";

export type DialogRequest = ParamsOut<typeof HostToServer, "dialog.request">;

/** A request the cards cannot serve, with the HTTP status the route answers. */
export class CardRefusal extends Error {
  override readonly name = "CardRefusal";
  constructor(
    readonly status: 400 | 404 | 409,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Delivers an answer that came after the session stopped holding. Resolves true when a session
 * still waiting on the dialog took it, false when the answer started a new prompt instead.
 */
export type CardResumer = (row: CardRow, answer: CardAnswer) => Promise<boolean>;

/** How long a session holds for an answer when its dialog sets no shorter timeout (plan D3). */
export const DEFAULT_HOLD_MS = {
  terminal: 30 * 60_000,
  node: 10 * 60_000,
} as const satisfies Record<CardOwner["type"], number>;

export interface CardsOptions {
  store: Store;
  log: Pick<Logger, "warn">;
  now?: () => number;
  holdMs?: Record<CardOwner["type"], number>;
}

type Waiter = (answer: CardAnswer | undefined) => void;

function clip(text: string): string {
  return text.length > CARD_TEXT_MAX ? `${text.slice(0, CARD_TEXT_MAX - 1)}…` : text;
}

/** The card for an extension dialog; undefined for one a card cannot show (`custom`, no options). */
export function dialogPrompt(request: DialogRequest): CardPrompt | undefined {
  const title = clip(request.title);
  switch (request.kind) {
    case "select": {
      const options = (request.options ?? []).slice(0, CARD_MAX_OPTIONS).map(clip);
      return options.length === 0 ? undefined : { kind: "select", title, options };
    }
    case "confirm":
      return { kind: "confirm", title, message: clip(request.message ?? "") };
    case "input":
      return {
        kind: "input",
        title,
        ...(request.placeholder === undefined ? {} : { placeholder: clip(request.placeholder) }),
      };
    case "editor":
      return {
        kind: "editor",
        title,
        ...(request.prefill === undefined ? {} : { prefill: request.prefill }),
      };
    case "custom":
      return undefined;
    default: {
      const unreachable: never = request.kind;
      throw new Error(`unknown dialog kind ${String(unreachable)}`);
    }
  }
}

/** What an extension dialog receives for `answer`; `null` is its refusal (undefined, or false). */
export function dialogValue(answer: CardAnswer | undefined): unknown {
  switch (answer?.kind) {
    case "select":
      return answer.choice;
    case "confirm":
      return answer.value;
    case "text":
      return answer.text;
    default:
      return null;
  }
}

function cardTitle(prompt: CardPrompt): string {
  switch (prompt.kind) {
    case "approval":
      return "the approval request";
    case "ask_user":
      return "your question";
    default:
      return `"${prompt.title}"`;
  }
}

function answerText(answer: CardAnswer): string {
  switch (answer.kind) {
    case "reject":
      return "declined";
    case "select":
      return answer.choice;
    case "confirm":
      return answer.value ? "yes" : "no";
    case "text":
      return answer.text;
    case "approval":
      return answer.approve ? "approved" : "denied";
    case "ask_user":
      return answer.answers.join("\n");
    default: {
      const unreachable: never = answer;
      throw new Error(`unknown answer ${JSON.stringify(unreachable)}`);
    }
  }
}

/** The prompt that resumes a parked session with a late answer. */
export function resumeText(card: Card, answer: CardAnswer): string {
  const what = cardTitle(card.prompt);
  return answer.kind === "reject"
    ? `The user declined ${what} (card #${card.id}) after you stopped waiting for it.`
    : `The user answered ${what} (card #${card.id}) after you stopped waiting for it:\n\n${answerText(answer)}`;
}

export class Cards {
  private readonly rows: CardRows;
  private readonly waiters = new Map<number, Set<Waiter>>();
  private readonly resumers = new Map<CardOwner["type"], CardResumer>();
  private readonly listeners = new Set<(card: Card) => void>();
  /** One answer at a time per card. */
  private readonly lock = createKeyedLock();
  private readonly now: () => number;

  constructor(private readonly options: CardsOptions) {
    this.rows = new CardRows(options.store);
    this.now = options.now ?? Date.now;
  }

  setResumer(ownerType: CardOwner["type"], resumer: CardResumer): void {
    this.resumers.set(ownerType, resumer);
  }

  get(id: number): Card | undefined {
    return this.rows.get(id)?.card;
  }

  /** `listener` runs after a card opens, is answered or is withdrawn, until the returned call. */
  onChange(listener: (card: Card) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** How long a session of `ownerType` holds for an answer before it parks. */
  holdMs(ownerType: CardOwner["type"]): number {
    return (this.options.holdMs ?? DEFAULT_HOLD_MS)[ownerType];
  }

  /** The open cards one session waits on, oldest first. */
  openFor(sessionKey: string): Card[] {
    return this.rows.openFor(sessionKey).map((row) => row.card);
  }

  /** The open cards of one Terminal tab, oldest first. */
  openInTab(projectId: string, tabId: string): Card[] {
    return this.openInProject(projectId).filter(
      (card) => card.owner.type === "terminal" && card.owner.tabId === tabId,
    );
  }

  /** The open cards of a project's Terminal tabs, oldest first. */
  openInProject(projectId: string): Card[] {
    return this.rows.openInProject(projectId).map((row) => row.card);
  }

  /** Stores a card. A dialog id already stored returns that card (a host that asked again). */
  open(input: {
    owner: CardOwner;
    sessionKey: string;
    prompt: CardPrompt;
    holdMs?: number;
    dialogId?: string;
  }): Card {
    if (input.dialogId !== undefined) {
      const earlier = this.rows.byDialog(input.dialogId);
      if (earlier !== undefined) return earlier.card;
    }
    const now = this.now();
    const { card } = this.rows.insert({
      owner: input.owner,
      sessionKey: input.sessionKey,
      dialogId: input.dialogId,
      prompt: input.prompt,
      createdAt: now,
      holdUntil: input.holdMs === undefined ? undefined : now + input.holdMs,
    });
    this.emit(card.id);
    return card;
  }

  /**
   * Waits for the card's answer until its `holdUntil` or `signal`. Undefined when the hold ended
   * without one or the card was withdrawn.
   */
  hold(id: number, signal?: AbortSignal): Promise<CardAnswer | undefined> {
    const card = this.get(id);
    if (card === undefined || card.status.state === "withdrawn") return Promise.resolve(undefined);
    if (card.status.state === "answered") return Promise.resolve(card.status.answer);
    if (signal?.aborted) return Promise.resolve(undefined);
    return new Promise((resolve) => {
      const set = this.waiters.get(id) ?? new Set<Waiter>();
      this.waiters.set(id, set);
      let timer: NodeJS.Timeout | undefined;
      const onAbort = () => done(undefined);
      const done: Waiter = (answer) => {
        if (!set.delete(done)) return;
        if (set.size === 0 && this.waiters.get(id) === set) this.waiters.delete(id);
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve(answer);
      };
      set.add(done);
      if (card.holdUntil !== undefined) {
        timer = setTimeout(onAbort, Math.max(0, card.holdUntil - this.now()));
      }
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }

  /** An extension's `dialog.request`: the card, then the hold. Resolves the dialog's reply. */
  async dialog(
    owner: CardOwner,
    request: DialogRequest,
    signal: AbortSignal,
  ): Promise<{ answer: unknown }> {
    const prompt = dialogPrompt(request);
    if (prompt === undefined) return { answer: null };
    const hold = this.holdMs(owner.type);
    const card = this.open({
      owner,
      sessionKey: request.sessionKey,
      prompt,
      dialogId: request.dialogId,
      holdMs: Math.min(hold, request.timeoutMs ?? hold),
    });
    return { answer: dialogValue(await this.hold(card.id, signal)) };
  }

  /**
   * Records the user's answer and delivers it: to the waiting session, else through the owner's
   * resumer. Answering an answered card returns the stored answer.
   */
  answer(id: number, request: AnswerCardRequest): Promise<AnswerCardResponse> {
    return this.lock(String(id), async () => {
      const row = this.rows.get(id);
      if (row === undefined) throw new CardRefusal(404, `no card #${id}`);
      const { card } = row;
      if (card.status.state === "answered") return { card, deliveredLive: row.deliveredLive };
      if (card.status.state === "withdrawn") {
        throw new CardRefusal(409, `card #${id} was withdrawn: its session went away`);
      }
      if (!answerFits(card.prompt, request.answer)) {
        throw new CardRefusal(400, `that answer does not fit card #${id}`);
      }
      this.rows.answer(id, request.answer, request.requestId, this.now());
      this.emit(id);
      const delivered = await this.deliver(row, request.answer);
      if (delivered) this.rows.markDelivered(id);
      const answered = this.rows.get(id);
      if (answered === undefined) throw new Error(`card #${id} vanished after its answer`);
      return { card: answered.card, deliveredLive: delivered };
    });
  }

  /** The session went away: its open cards are withdrawn and their holds end. */
  withdraw(sessionKey: string): void {
    for (const id of this.rows.withdrawOpen(sessionKey, this.now())) {
      // Each waiter deletes itself from the set being visited, which a Set iteration allows.
      for (const waiter of this.waiters.get(id) ?? []) waiter(undefined);
      this.emit(id);
    }
  }

  private emit(id: number): void {
    const card = this.get(id);
    if (card === undefined) return;
    for (const listener of this.listeners) {
      try {
        listener(card);
      } catch (err) {
        this.options.log.warn({ err, cardId: id }, "card listener failed");
      }
    }
  }

  private async deliver(row: CardRow, answer: CardAnswer): Promise<boolean> {
    const waiting = this.waiters.get(row.card.id);
    if (waiting !== undefined && waiting.size > 0) {
      for (const waiter of waiting) waiter(answer);
      return true;
    }
    const resume = this.resumers.get(row.card.owner.type);
    if (resume === undefined) return false;
    try {
      return await resume(row, answer);
    } catch (err) {
      this.options.log.warn({ err, cardId: row.card.id }, "late card answer did not resume");
      return false;
    }
  }
}
