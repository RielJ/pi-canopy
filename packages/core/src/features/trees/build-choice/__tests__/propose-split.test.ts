/** The head proposes a split, the user reviews it, and the agents start on the head's branch. */
import type { BuildCard, CardAnswer } from "@pi-canopy/shared/cards/cards";
import type { SplitAgent } from "@pi-canopy/shared/cards/split";
import type { JsonObject } from "@pi-canopy/shared/json";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
import {
  callTool,
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";

const HELD: ScriptedTurn = { steps: [{ kind: "hold" }], usage: null };
const eventually = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 5000 });

let fx: NodeFixture;
let calls = 0;
beforeEach(async () => {
  fx = await createNodeFixture(undefined, { headMode: "discuss", asksSplits: true });
  calls = 0;
});
afterEach(() => fx.close());

const agent = (title: string, more: Partial<SplitAgent> = {}) => ({
  title,
  brief: `Do ${title}.`,
  mode: "build" as const,
  ...more,
});
const propose = (children: JsonObject[], threadId = fx.headId) =>
  callTool(fx, {
    threadId,
    name: "propose_children",
    input: { children, reason: "Both can run at once." },
    callId: `c${(calls += 1)}`,
  });

const openCards = (): BuildCard[] =>
  fx.nodes.waits.cardsOf(fx.headId).flatMap((card) => (card.kind === "build" ? [card] : []));
function answer(value: CardAnswer) {
  const [card] = openCards();
  if (card === undefined) throw new Error("no build card");
  return fx.nodes.answers.answer({ cardId: card.id, answer: value });
}
const split = (
  agents: SplitAgent[],
  more: Partial<Extract<CardAnswer, { kind: "build" }>> = {},
): CardAnswer => ({ kind: "build", choice: "split", agents, ...more });

const children = () =>
  fx.records
    .listThreads({ treeId: fx.headId, archived: true })
    .filter((thread) => thread.parentId === fx.headId)
    .toSorted((a, b) => a.order - b.order);
const tree = () => fx.records.getTree(fx.headId);
const last = () => messagesTo(fx, fx.headId).at(-1) ?? "";

describe("a split the head proposes", () => {
  it("starts nothing, and offers it with the two places to build alone", async () => {
    expect(await propose([agent("a"), agent("b", { after: "a" })])).toMatchObject({
      kind: "ok",
      text: expect.stringContaining("Nothing started yet"),
    });
    expect(children()).toEqual([]);
    expect(openCards()).toMatchObject([
      {
        reason: "Both can run at once.",
        options: ["split", "own_worktree", "project_folder"],
        recommended: "split",
        split: { agents: [{ title: "a" }, { title: "b", dependsOn: [0] }], movesSession: true },
      },
    ]);
    expect(await propose([agent("c")])).toMatchObject({ kind: "error" });
  });

  it("moves the head first, then starts the agents as the user left them", async () => {
    fx.fake.script([HELD, HELD, HELD]);
    await propose([
      agent("a"),
      agent("b"),
      { ...agent("c", { after: "a" }), waitsFor: [{ node: "b", need: "its part" }] },
    ]);
    await answer(split([agent("a", { brief: "Do it well." }), agent("c", { dependsOn: [0] })]));
    await eventually(() => expect(last()).toContain("The user approved the split"));
    const head = fx.records.getThread(fx.headId);
    expect(head).toMatchObject({ mode: "build", role: "lead" });
    expect(tree()).toMatchObject({ buildChoice: "own_worktree", splitsUnasked: false });
    await eventually(() =>
      expect(children()).toMatchObject([
        { title: "a", lifecycle: "active" },
        { title: "c", lifecycle: "draft" },
      ]),
    );
    const [first] = children();
    await eventually(() => expect(messagesTo(fx, first?.id ?? "")).toEqual(["Do it well."]));
  });

  it("holds the agents while the head cannot move yet", async () => {
    await propose([agent("a")]);
    let fail = (): void => {};
    vi.spyOn(fx.worktrees, "ensure").mockReturnValue(
      new Promise((resolve) => {
        fail = () => resolve({ kind: "failed", message: "disk full" });
      }),
    );
    await answer(split([agent("a")]));
    fx.nodes.scheduler.kick(fx.headId);
    expect(children()).toMatchObject([{ title: "a", lifecycle: "draft" }]);

    fail();
    await eventually(() => expect(last()).toContain("disk full"));
    expect(last()).toContain('did not start and are gone: 1A "a"');
    expect(children()).toEqual([]);
    expect(tree()?.buildChoice).toBeNull();
    // The same titles are free again.
    expect(await propose([agent("a")])).toMatchObject({ kind: "ok" });
  });

  it("starts agents that only read without a worktree for the head", async () => {
    fx.fake.script([HELD]);
    await propose([agent("a", { mode: "discuss" })]);
    await answer(split([agent("a", { mode: "discuss" })]));
    expect(children()).toMatchObject([{ title: "a", lifecycle: "active" }]);
    expect(tree()?.buildChoice).toBeNull();
    await eventually(() => expect(last()).toContain("The user approved the split"));
    expect(fx.records.getThread(fx.headId)?.mode).toBe("discuss");
  });

  it("asks for every split until the user says not to", async () => {
    fx.fake.script([HELD, HELD, HELD, HELD]);
    await propose([agent("a")]);
    await answer(split([agent("a")]));
    await eventually(() => expect(tree()?.buildChoice).toBe("own_worktree"));
    await eventually(() => expect(fx.records.getThread(fx.headId)?.mode).toBe("build"));

    await propose([agent("b", { after: "a" })]);
    expect(openCards()).toMatchObject([
      {
        options: ["split"],
        split: { movesSession: false, agents: [{ title: "b", after: "a" }] },
      },
    ]);
    // A card from before `after` says `buildsOn`: in that place, without the wait.
    await answer(split([agent("b", { buildsOn: ["a"] })], { dontAskAgain: true }));
    const [a, b] = children();
    expect(b).toMatchObject({ afterId: a?.id, startedEarly: true, dependsOn: [] });

    expect(await propose([agent("c", { independent: true })])).toMatchObject({
      kind: "ok",
      text: expect.stringContaining("Added 1 child"),
    });
    expect(openCards()).toEqual([]);
    expect(children().map(({ title }) => title)).toEqual(["a", "b", "c"]);
  });

  it("does not ask for a split of an agent", async () => {
    fx.fake.script([HELD, HELD]);
    await propose([agent("a", { mode: "discuss", lead: true })]);
    await answer(split([agent("a", { mode: "discuss", lead: true })]));
    await eventually(() => expect(children()).toMatchObject([{ lifecycle: "active" }]));
    const lead = children()[0]?.id ?? "";
    const below = await propose([agent("below", { mode: "discuss" })], lead);
    expect(below).toMatchObject({ kind: "ok", text: expect.stringContaining("Added 1 child") });
  });

  it("refuses an answer whose agents cannot start, and keeps the card", async () => {
    await propose([agent("a"), agent("b")]);
    await expect(
      answer(split([agent("a", { dependsOn: [1] }), agent("b", { dependsOn: [0] })])),
    ).rejects.toThrow("wait on each other");
    await expect(answer(split([agent("a", { skills: ["nope"] })]))).rejects.toThrow("nope");
    await expect(answer({ kind: "build", choice: "split" })).rejects.toThrow("needs its agents");
    expect(openCards()).toHaveLength(1);
    expect(children()).toEqual([]);
  });
});
