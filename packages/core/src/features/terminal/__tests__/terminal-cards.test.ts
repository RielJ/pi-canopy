/** An extension's dialogs in a Terminal tab as the project's cards (F130). */
import type { CardAnswer, DecisionCard } from "@pi-canopy/shared/cards/cards";
import type { ServerMessage } from "@pi-canopy/shared/sync/sync";
import { TerminalSendRequestSchema } from "@pi-canopy/shared/terminal/terminal-requests";
import { afterAll, expect, it, vi } from "vitest";
import { ASK_TOOL, type AskDialog } from "@/features/harness/pi/__tests__/contract-extension";
import { disposePiFixtures } from "@/features/harness/pi/__tests__/pi-contract-fixture";
import { PROJECT, terminalFixture } from "./terminal-fixture";

afterAll(disposePiFixtures);
vi.setConfig({ testTimeout: 60_000 });

const until = (check: () => void | Promise<void>) =>
  vi.waitFor(check, { timeout: 20_000, interval: 20 });

/** A tab whose running turn has opened `dialogs`. */
async function asking(...dialogs: AskDialog[]) {
  const t = await terminalFixture();
  t.pi.script([
    {
      steps: [
        {
          kind: "toolCall",
          name: ASK_TOOL,
          toolKind: "other",
          paths: [],
          args: { dialogs },
          output: "",
        },
        { kind: "text", text: "went on" },
      ],
      usage: null,
    },
  ]);
  const tab = await t.tabs.create(PROJECT, { requestId: "c1", fork: false });
  const page = await t.subscribe(tab.id);
  const message = TerminalSendRequestSchema.parse({ requestId: "m1", text: "ask" });
  await t.tabs.send(tab.id, message);
  return { t, tab, page };
}

type Fixture = Awaited<ReturnType<typeof asking>>["t"];

const titles = async (t: Fixture): Promise<string[]> =>
  (await t.tabs.cards(PROJECT)).map((card) => (card.kind === "prompt" ? card.prompt.title : ""));

async function cardId(t: Fixture, title: string): Promise<string> {
  const cards = await t.tabs.cards(PROJECT);
  const card = cards.find((each) => each.kind === "prompt" && each.prompt.title === title);
  if (card === undefined) throw new Error(`no card ${title}`);
  return card.id;
}

it("lists a tab's dialogs oldest first, and each answer reaches its dialog", async () => {
  const { t, page } = await asking(
    { kind: "select", title: "Color", options: ["red", "blue"] },
    { kind: "input", title: "Name" },
    { kind: "input", title: "Declined" },
  );
  await until(async () => expect(await titles(t)).toEqual(["Color", "Name", "Declined"]));
  const [color, name, declined] = await t.tabs.cards(PROJECT);
  expect(color).toMatchObject({
    origin: "harness",
    prompt: { kind: "select", options: [{ label: "red" }, { label: "blue" }] },
  });
  const pick: CardAnswer = { kind: "select", choices: ["blue"] };
  await expect(
    t.tabs.answerCard(color?.id ?? "", { kind: "confirm", value: true }),
  ).rejects.toMatchObject({ status: 400 });
  const taken = { answer: pick, delivery: "now" };
  expect(await t.tabs.answerCard(color?.id ?? "", pick)).toEqual(taken);
  // A second answer gets the first one back.
  const second = await t.tabs.answerCard(color?.id ?? "", { kind: "select", choices: ["red"] });
  expect(second).toEqual(taken);
  await t.tabs.answerCard(name?.id ?? "", { kind: "text", text: "main" });
  await t.tabs.answerCard(declined?.id ?? "", { kind: "reject" });
  await until(() => expect(page.text()).toContain("went on"));
  expect(page.text()).toContain(
    JSON.stringify(JSON.stringify(["blue", "main", null])).slice(1, -1),
  );
  expect(await titles(t)).toEqual([]);
  expect(await t.tabs.answerCard("nope", pick)).toBeUndefined();
  t.close();
});

it("withdraws the card of a dialog that timed out", async () => {
  const { t, page } = await asking({
    kind: "select",
    title: "Color",
    options: ["red"],
    timeout: 1500,
  });
  await until(async () => expect(await titles(t)).toEqual(["Color"]));
  const id = await cardId(t, "Color");
  await until(() => expect(page.text()).toContain("went on"));
  expect(await titles(t)).toEqual([]);
  await expect(t.tabs.answerCard(id, { kind: "select", choices: ["red"] })).rejects.toMatchObject({
    status: 409,
  });
  t.close();
});

it("keeps the card over a server restart, and takes its answer before the tab is opened", async () => {
  const { t, tab } = await asking(
    { kind: "input", title: "First" },
    { kind: "input", title: "Second" },
  );
  await until(async () => expect(await titles(t)).toEqual(["First", "Second"]));
  const first = await cardId(t, "First");
  await t.restart();
  expect(await t.tabs.answerCard(first, { kind: "text", text: "one" })).toMatchObject({
    delivery: "now",
  });
  expect(await titles(t)).toEqual(["Second"]);
  await t.tabs.answerCard(await cardId(t, "Second"), { kind: "text", text: "two" });
  const page = await t.subscribe(tab.id);
  await until(() => expect(page.text()).toContain("went on"));
  t.close();
});

/** The card titles a page shows from its messages alone, as the web does. */
function shownTitles(messages: readonly ServerMessage[]): string[] {
  const shown = new Map<string, DecisionCard>();
  for (const message of messages) {
    if (message.type === "thread.snapshot") {
      shown.clear();
      for (const card of message.cards) shown.set(card.key, card);
    } else if (message.type === "thread.cards") {
      for (const key of message.remove) shown.delete(key);
      for (const card of message.upsert) shown.set(card.key, card);
    }
  }
  return [...shown.values()].map((card) =>
    card.kind === "prompt" ? card.prompt.title : card.kind,
  );
}

it("shows an open page each card as it comes and goes, and a later page the open one (F146)", async () => {
  const { t, tab, page } = await asking(
    { kind: "input", title: "First" },
    { kind: "select", title: "Second", options: ["red"], timeout: 3000 },
  );
  await until(() => expect(shownTitles(page.messages)).toEqual(["First", "Second"]));
  const late = await t.subscribe(tab.id);
  expect(shownTitles(late.messages)).toEqual(["First", "Second"]);
  // The second one times out by itself.
  await until(() => expect(shownTitles(page.messages)).toEqual(["First"]));
  await t.tabs.answerCard(await cardId(t, "First"), { kind: "text", text: "one" });
  await until(() => expect(shownTitles(page.messages)).toEqual([]));
  await until(() => expect(shownTitles(late.messages)).toEqual([]));
  t.close();
});

it("shows no card for a dialog that ended while the server was down (F146)", async () => {
  const { t, tab, page } = await asking({
    kind: "select",
    title: "Color",
    options: ["red"],
    timeout: 3000,
  });
  await until(() => expect(shownTitles(page.messages)).toEqual(["Color"]));
  await t.restart();
  await new Promise((resolve) => setTimeout(resolve, 3500));
  const after = await t.subscribe(tab.id);
  expect(shownTitles(after.messages)).toEqual([]);
  t.close();
});

it("withdraws a dialog that timed out while the server was down", async () => {
  const { t } = await asking({ kind: "select", title: "Color", options: ["red"], timeout: 3000 });
  await until(async () => expect(await titles(t)).toEqual(["Color"]));
  await t.restart();
  await until(async () => expect(await titles(t)).toEqual([]));
  t.close();
});

it("drops the cards with the tab's host, and deletes them with the tab", async () => {
  const count = (t: Fixture) => t.store.db.prepare("SELECT count(*) AS n FROM cards").get()?.["n"];
  const lost = await asking({ kind: "input", title: "Name" });
  await until(async () => expect(await titles(lost.t)).toEqual(["Name"]));
  process.kill(await lost.t.hostPid(lost.tab.id), "SIGKILL");
  await until(async () => expect(await titles(lost.t)).toEqual([]));
  lost.t.close();

  const { t, tab } = await asking({ kind: "input", title: "Name" });
  await until(async () => expect(await titles(t)).toEqual(["Name"]));
  const id = await cardId(t, "Name");
  await t.tabs.close(tab.id, "x1");
  expect(count(t)).toBe(0);
  expect(await t.tabs.answerCard(id, { kind: "text", text: "late" })).toBeUndefined();
  t.close();
});
