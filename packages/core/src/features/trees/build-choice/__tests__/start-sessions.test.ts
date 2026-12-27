/** The head starts separate sessions: the user reviews them, and each gets its own tree. */
import type { BuildCard, CardAnswer } from "@pi-canopy/shared/cards/cards";
import type { NewSessionPlan } from "@pi-canopy/shared/cards/separate";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
import {
  callTool,
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";
import { createSessionFinished } from "../session-finished";

const HELD: ScriptedTurn = { steps: [{ kind: "hold" }], usage: null };
const eventually = (check: () => void | Promise<void>) => vi.waitFor(check, { timeout: 5000 });
const A = { title: "Search", brief: "Build search." };
const B = { title: "Export", brief: "Build export." };

let fx: NodeFixture;
let calls = 0;
beforeEach(async () => {
  fx = await createNodeFixture(undefined, { headMode: "discuss", asksSplits: true });
  calls = 0;
});
afterEach(() => fx.close());

const call = (name: "start_sessions" | "propose_complete", input: Record<string, unknown>) =>
  callTool(fx, {
    threadId: fx.headId,
    name,
    input: JSON.parse(JSON.stringify(input)),
    callId: `c${(calls += 1)}`,
  });
const start = (sessions: NewSessionPlan[]) =>
  call("start_sessions", { sessions, reason: "They share no files." });
const openCards = (): BuildCard[] =>
  fx.nodes.waits.cardsOf(fx.headId).flatMap((card) => (card.kind === "build" ? [card] : []));
function answer(value: CardAnswer) {
  const [card] = openCards();
  if (card === undefined) throw new Error("no build card");
  return fx.nodes.answers.answer({ cardId: card.id, answer: value });
}
const started = () => fx.records.listTrees({ driverId: fx.headId });
const last = () => messagesTo(fx, fx.headId).at(-1) ?? "";

describe("separate sessions", () => {
  it("starts nothing until the user agrees, and offers one split as well", async () => {
    expect(await start([A, B])).toMatchObject({ kind: "ok" });
    expect(started()).toEqual([]);
    expect(openCards()).toMatchObject([
      {
        options: ["separate", "split", "own_worktree", "project_folder"],
        recommended: "separate",
        sessions: [A, B],
        split: { agents: [{ title: "Search" }, { title: "Export" }] },
      },
    ]);
  });

  it("starts the ones the user kept, each with its brief and its own worktree", async () => {
    fx.fake.script([HELD, HELD, HELD]);
    await start([A, B]);
    const edited = { ...B, brief: "Export as CSV only." };
    await answer({ kind: "build", choice: "separate", sessions: [edited] });
    expect(started()).toMatchObject([{ title: "Export", driverId: fx.headId }]);
    const [tree] = started();
    const id = tree?.id ?? "";
    await eventually(() => expect(messagesTo(fx, id)).toEqual(["Export as CSV only."]));
    expect(fx.records.getThread(id)).toMatchObject({ mode: "build", parentId: null });
    expect(fx.records.getTree(fx.headId)?.buildChoice).toBe("separate");
    await eventually(() => expect(last()).toContain('"Export"'));
    expect(last()).toContain("`ask_user`");
    expect(fx.records.getThread(fx.headId)?.mode).toBe("discuss");
  });

  it("starts none when the user says not now", async () => {
    await start([A, B]);
    await answer({ kind: "reject" });
    expect(started()).toEqual([]);
    expect(openCards()).toEqual([]);
  });

  it("refuses separate sessions without their briefs", async () => {
    await start([A, B]);
    await expect(answer({ kind: "build", choice: "separate" })).rejects.toThrow("briefs");
    expect(openCards()).toHaveLength(1);
  });
});

describe("a started session that is finished", () => {
  async function startOne() {
    await start([A]);
    await answer({ kind: "build", choice: "separate", sessions: [A] });
    const [tree] = started();
    if (tree === undefined) throw new Error("no session started");
    return tree;
  }
  const finished = (isMerged: boolean) =>
    createSessionFinished({
      records: fx.records,
      outbox: fx.nodes.outbox,
      summaryOf: async () => ({ ok: true, value: "Search works." }),
      featureMerge: async () => ({
        branch: "canopy/search",
        base: "main",
        mergeState: isMerged ? "merged" : "none",
      }),
      kick: (treeId) => void fx.nodes.scheduler.kick(treeId),
      log: pino({ level: "silent" }),
    });

  it("tells the session that started it, with its last word", async () => {
    const tree = await startOne();
    const tell = await finished(false).prepare(tree.id);
    tell({ kind: "merged", sha: "abc" });
    tell({ kind: "merged", sha: "abc" });
    await eventually(() => expect(last()).toContain('"Search" you started was merged'));
    expect(last()).toContain("Search works.");
    expect(messagesTo(fx, fx.headId).filter((text) => text.includes("was merged"))).toHaveLength(1);
  });

  it("does not repeat itself when a merged session is closed", async () => {
    const tree = await startOne();
    const before = messagesTo(fx, fx.headId).length;
    (await finished(true).prepare(tree.id))({ kind: "closed", outcome: "done", at: 1 });
    (await finished(false).prepare(fx.headId))({ kind: "closed", outcome: "done", at: 1 });
    expect(messagesTo(fx, fx.headId).filter((text) => text.includes("was closed"))).toEqual([]);
    expect(messagesTo(fx, fx.headId).length).toBeLessThanOrEqual(before + 1);
  });

  it("lets the head say everything is finished only when it started some", async () => {
    expect(await call("propose_complete", { summary: "All in." })).toMatchObject({ kind: "error" });
    await startOne();
    expect(await call("propose_complete", { summary: "All in." })).toMatchObject({ kind: "ok" });
    expect(fx.records.getThread(fx.headId)?.pendingCompletion).toBe("All in.");
  });

  it("does not let the head ask again after the user dismissed it", async () => {
    const { createdAt } = await startOne();
    const dismissedAt = (completionDismissedAt: number) =>
      fx.records.updateThread({ id: fx.headId, patch: { completionDismissedAt } });
    dismissedAt(createdAt + 1);
    expect(await call("propose_complete", { summary: "All in." })).toMatchObject({ kind: "error" });
    expect(fx.records.getThread(fx.headId)?.pendingCompletion).toBeNull();
    dismissedAt(createdAt - 1);
    expect(await call("propose_complete", { summary: "All in." })).toMatchObject({ kind: "ok" });
  });
});
