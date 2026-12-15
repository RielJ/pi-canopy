import { randomUUID } from "node:crypto";
import { RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import type { Card, CardAnswer, CardOwner } from "@pi-canopy/shared/engine/cards";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import type { CardRow } from "./card-rows";
import { CardRefusal, Cards, type DialogRequest, resumeText } from "./cards";

const tab: CardOwner = { type: "terminal", projectId: "p1", tabId: "tt_1" };
const pick: DialogRequest = {
  sessionKey: "tt_1",
  dialogId: "d1",
  kind: "select",
  title: "Pick a color",
  options: ["red", "blue"],
};
const answerReq = (answer: CardAnswer) => ({
  requestId: RequestIdSchema.parse(randomUUID()),
  answer,
});
const never = () => new AbortController().signal;

let store: Store;
let warn: ReturnType<typeof vi.fn<(obj: unknown, msg?: string) => void>>;
let cards: Cards;

beforeEach(async () => {
  store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  warn = vi.fn<(obj: unknown, msg?: string) => void>();
  cards = new Cards({ store, log: { warn }, holdMs: { terminal: 1_000, node: 1_000 } });
});

afterEach(() => {
  vi.useRealTimers();
  store.close();
});

/** Lets the dialog store its card, then returns it. */
async function openedCard() {
  await Promise.resolve();
  const [card] = cards.openInProject("p1");
  if (card === undefined) throw new Error("no open card");
  return card;
}

describe("Cards", () => {
  it("delivers an answer within the hold to the waiting dialog", async () => {
    const reply = cards.dialog(tab, pick, never());
    const card = await openedCard();
    expect(card).toMatchObject({
      owner: tab,
      prompt: { kind: "select", title: "Pick a color", options: ["red", "blue"] },
      status: { state: "open" },
    });

    const res = await cards.answer(card.id, answerReq({ kind: "select", choice: "blue" }));

    expect(await reply).toEqual({ answer: "blue" });
    expect(res.deliveredLive).toBe(true);
    expect(res.card.status).toMatchObject({ state: "answered", answer: { choice: "blue" } });
    expect(cards.openInProject("p1")).toEqual([]);
  });

  it("refuses the dialog when the hold ends, keeps the card, and resumes on a late answer", async () => {
    vi.useFakeTimers();
    const reply = cards.dialog(tab, pick, never());
    const card = await openedCard();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(await reply).toEqual({ answer: null });
    expect(cards.get(card.id)?.status.state).toBe("open");

    const resumed: Array<[CardRow, CardAnswer]> = [];
    cards.setResumer("terminal", async (row, answer) => {
      resumed.push([row, answer]);
      return false;
    });
    const res = await cards.answer(card.id, answerReq({ kind: "select", choice: "red" }));

    expect(res.deliveredLive).toBe(false);
    expect(resumed.map(([row, answer]) => [row.dialogId, answer])).toEqual([
      ["d1", { kind: "select", choice: "red" }],
    ]);
  });

  it("holds no longer than the dialog's own timeout", async () => {
    vi.useFakeTimers();
    const reply = cards.dialog(tab, { ...pick, timeoutMs: 100 }, never());
    await vi.advanceTimersByTimeAsync(100);
    expect(await reply).toEqual({ answer: null });
  });

  it("returns the stored answer to a repeated answer", async () => {
    const reply = cards.dialog(tab, pick, never());
    const card = await openedCard();
    await cards.answer(card.id, answerReq({ kind: "select", choice: "blue" }));
    await reply;

    const again = await cards.answer(card.id, answerReq({ kind: "reject" }));

    expect(again.deliveredLive).toBe(true);
    expect(again.card.status).toMatchObject({ answer: { kind: "select", choice: "blue" } });
  });

  it("refuses unknown cards, withdrawn cards and answers that do not fit", async () => {
    const reply = cards.dialog(tab, pick, never());
    const card = await openedCard();

    await expect(cards.answer(999, answerReq({ kind: "reject" }))).rejects.toMatchObject({
      status: 404,
    });
    await expect(
      cards.answer(card.id, answerReq({ kind: "select", choice: "green" })),
    ).rejects.toMatchObject({ status: 400 });
    await expect(cards.answer(card.id, answerReq({ kind: "text", text: "x" }))).rejects.toThrow(
      CardRefusal,
    );

    cards.withdraw("tt_1");
    expect(await reply).toEqual({ answer: null });
    await expect(cards.answer(card.id, answerReq({ kind: "reject" }))).rejects.toMatchObject({
      status: 409,
    });
  });

  it("answers a reject as a refusal", async () => {
    const reply = cards.dialog(tab, pick, never());
    const card = await openedCard();
    await cards.answer(card.id, answerReq({ kind: "reject" }));
    expect(await reply).toEqual({ answer: null });
  });

  it("ends the hold when the host aborts the dialog", async () => {
    const abort = new AbortController();
    const reply = cards.dialog(tab, pick, abort.signal);
    await openedCard();
    abort.abort();
    expect(await reply).toEqual({ answer: null });
  });

  it("reuses the card when a host asks the same dialog again", async () => {
    const first = cards.dialog(tab, pick, never());
    const card = await openedCard();
    const second = cards.dialog(tab, pick, never());
    await Promise.resolve();

    expect(cards.openInProject("p1").map((c) => c.id)).toEqual([card.id]);
    await cards.answer(card.id, answerReq({ kind: "select", choice: "red" }));
    expect(await Promise.all([first, second])).toEqual([{ answer: "red" }, { answer: "red" }]);
  });

  it("refuses a dialog a card cannot show without storing one", async () => {
    expect(await cards.dialog(tab, { ...pick, kind: "custom" }, never())).toEqual({ answer: null });
    expect(await cards.dialog(tab, { ...pick, options: [] }, never())).toEqual({ answer: null });
    expect(cards.openInProject("p1")).toEqual([]);
  });

  it("tells listeners when a card opens, is answered and is withdrawn", async () => {
    const seen: string[] = [];
    const stop = cards.onChange((card) => seen.push(`${card.id}:${card.status.state}`));
    void cards.dialog(tab, pick, never());
    const first = await openedCard();
    await cards.answer(first.id, answerReq({ kind: "select", choice: "red" }));
    void cards.dialog(tab, { ...pick, dialogId: "d2" }, never());
    const second = await openedCard();
    expect(cards.openInTab("p1", "tt_1").map((c) => c.id)).toEqual([second.id]);
    expect(cards.openInTab("p1", "tt_2")).toEqual([]);
    cards.withdraw("tt_1");
    stop();
    void cards.dialog(tab, { ...pick, dialogId: "d3" }, never());
    await openedCard();

    expect(seen).toEqual([
      `${first.id}:open`,
      `${first.id}:answered`,
      `${second.id}:open`,
      `${second.id}:withdrawn`,
    ]);
  });

  it("lists only the open cards of the project", async () => {
    const other: CardOwner = { type: "terminal", projectId: "p2", tabId: "tt_2" };
    void cards.dialog(tab, pick, never());
    void cards.dialog(other, { ...pick, sessionKey: "tt_2", dialogId: "d2" }, never());
    void cards.dialog(tab, { ...pick, kind: "confirm", dialogId: "d3", message: "Sure?" }, never());
    await Promise.resolve();

    expect(cards.openInProject("p1").map((c) => c.prompt.kind)).toEqual(["select", "confirm"]);
    cards.withdraw("tt_1");
    expect(cards.openInProject("p1")).toEqual([]);
    expect(cards.openInProject("p2")).toHaveLength(1);
  });

  it("records a late answer whose resume failed, and logs it", async () => {
    vi.useFakeTimers();
    const reply = cards.dialog(tab, pick, never());
    const card = await openedCard();
    await vi.advanceTimersByTimeAsync(1_000);
    await reply;
    cards.setResumer("terminal", async () => {
      throw new Error("host gone");
    });

    const res = await cards.answer(card.id, answerReq({ kind: "select", choice: "red" }));

    expect(res).toMatchObject({ deliveredLive: false, card: { status: { state: "answered" } } });
    expect(warn).toHaveBeenCalledOnce();
  });

  it("answers a card stored by another Cards instance through the resumer", async () => {
    // A server restart: the row survives, the in-memory hold does not.
    const reply = cards.dialog(tab, pick, never());
    const card = await openedCard();
    const fresh = new Cards({ store, log: { warn } });
    fresh.setResumer("terminal", async () => true);

    const res = await fresh.answer(card.id, answerReq({ kind: "select", choice: "blue" }));

    expect(res.deliveredLive).toBe(true);
    cards.withdraw("tt_1");
    expect(await reply).toEqual({ answer: null });
  });
});

describe("resumeText", () => {
  it("names the card and carries the answer", () => {
    const card: Card = {
      id: 7,
      owner: tab,
      prompt: { kind: "select", title: "Pick a color", options: ["red"] },
      source: "extension",
      status: { state: "open" },
      createdAt: 0,
    };
    expect(resumeText(card, { kind: "select", choice: "red" })).toBe(
      'The user answered "Pick a color" (card #7) after you stopped waiting for it:\n\nred',
    );
    expect(resumeText(card, { kind: "reject" })).toBe(
      'The user declined "Pick a color" (card #7) after you stopped waiting for it.',
    );
  });
});
