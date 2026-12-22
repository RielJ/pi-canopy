/** A driver launches a tree after the user's yes, and its header follows that tree. */
import { rename } from "node:fs/promises";
import type { CardAnswer } from "@pi-canopy/shared/cards/cards";
import type { ServerMessage } from "@pi-canopy/shared/sync/sync";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createTopicRegistry } from "@/features/sync/topics";
import { createReadModel } from "../../read-model/read-model";
import {
  callTool,
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";
import { createBackgroundSources } from "../../sessions/background-sources";
import { registerThreadTopic } from "../../sync/thread-topic";

const DRIVER = "driver-1";
const YES: CardAnswer = { kind: "confirm", value: true };
const NO: CardAnswer = { kind: "confirm", value: false };

let fx: NodeFixture;
beforeEach(async () => {
  fx = await createNodeFixture();
  fx.records.createThread({
    id: DRIVER,
    treeId: fx.headId,
    parentId: fx.headId,
    kind: "fork",
    title: "Plan a dark mode",
    mode: "discuss",
    role: "driver",
  });
});
afterEach(() => fx.close());

type Runtime = Pick<NodeFixture, "nodes" | "started" | "attached">;

const launch = (title = "Dark mode", callId = "c1", on: Runtime = fx) =>
  callTool(on, {
    threadId: DRIVER,
    name: "launch_tree",
    callId,
    input: { title, brief: `Build ${title}.` },
  });
/** A head gets its worktree before its first message, which takes git a moment. */
const eventually = (check: () => void) => vi.waitFor(check, { timeout: 5000 });
const launched = () => fx.records.listTrees({ driverId: DRIVER });

function openCardId(): string {
  const [card] = fx.nodes.waits.cardsOf(DRIVER);
  if (card?.kind !== "prompt") throw new Error("the driver has no open card");
  return card.id;
}

const answer = (cardId: string, value: CardAnswer, on: Pick<NodeFixture, "nodes"> = fx) =>
  on.nodes.answers.answer({ cardId, answer: value });

async function launchTree(title: string, callId: string): Promise<string> {
  await launch(title, callId);
  await answer(openCardId(), YES);
  const tree = launched().find((each) => each.title === title);
  if (tree === undefined) throw new Error(`${title} was not launched`);
  return tree.id;
}

const addNode = (treeId: string, id: string) =>
  fx.records.createThread({
    id,
    treeId,
    parentId: treeId,
    kind: "fork",
    title: id,
    mode: "discuss",
    brief: `Do ${id}.`,
  });

const driverOf = async () =>
  (await createReadModel({ ...fx, waits: fx.nodes.waits }).header(DRIVER))?.grow?.driver;

describe("launch_tree", () => {
  it("launches nothing before the yes, then a linked tree whose head gets the brief", async () => {
    await launch();
    expect(launched()).toEqual([]);
    expect(await driverOf()).toEqual({});

    await answer(openCardId(), YES);
    const [tree] = launched();
    expect(tree).toMatchObject({ title: "Dark mode", driverId: DRIVER, system: null });
    const id = tree?.id ?? "";
    await eventually(() => expect(messagesTo(fx, id)).toEqual(["Build Dark mode."]));
    // Its own branch, not the checkout.
    expect(fx.records.getThread(id)).toMatchObject({ mode: "build", role: "lead" });
    expect(fx.records.getThread(id)?.worktreePath).not.toBeNull();
    await eventually(() => expect(messagesTo(fx, DRIVER).at(-1)).toContain("is launched"));
  });

  it("makes one tree per call, also when call and answer repeat after a restart", async () => {
    await launch();
    const cardId = openCardId();
    await Promise.all([answer(cardId, YES), answer(cardId, YES)]);
    await fx.nodes.stop();
    const again = await fx.restart();
    await launch("Dark mode", "c1", again);
    await answer(cardId, YES, again);
    expect(again.nodes.waits.cardsOf(DRIVER)).toEqual([]);
    expect(launched()).toHaveLength(1);
  });

  it("launches nothing on a no, and tells the driver", async () => {
    await launch();
    await answer(openCardId(), NO);
    expect(launched()).toEqual([]);
    await eventually(() => expect(messagesTo(fx, DRIVER).at(-1)).toContain("is not launched"));
  });

  it("keeps the card open when the repo cannot start a tree", async () => {
    await launch();
    const cardId = openCardId();
    const path = fx.records.getTree(fx.headId)?.repo.path ?? "";
    await rename(path, `${path}-away`);
    await expect(answer(cardId, YES)).rejects.toMatchObject({ code: "repo_invalid" });
    await rename(`${path}-away`, path);
    expect(launched()).toEqual([]);
    expect(openCardId()).toBe(cardId);
  });
});

describe("the driver's progress", () => {
  it("counts each tree's nodes without its head, and leaves an abandoned tree out", async () => {
    const first = await launchTree("One", "c1");
    fx.clock.now += 1;
    const second = await launchTree("Two", "c2");
    for (const id of ["a", "b", "c"]) addNode(first, id);
    fx.records.updateThread({ id: "a", patch: { lifecycle: "completed" } });
    fx.records.updateThread({ id: "b", patch: { lifecycle: "dropped" } });
    const progress = { done: 1, total: 2, needsYou: 0, dropped: 1 };
    expect(await driverOf()).toMatchObject({
      featureRootId: first,
      progress,
      trees: [
        { rootId: first, title: "One", progress, waitsOn: [] },
        { rootId: second, title: "Two", progress: { done: 0, total: 0, needsYou: 0 } },
      ],
    });
    fx.records.updateTree({
      id: first,
      patch: { closed: { outcome: "abandoned", reason: null, at: 1 } },
    });
    fx.records.updateTree({
      id: second,
      patch: { closed: { outcome: "done", reason: null, at: 1 } },
    });
    expect((await driverOf())?.trees).toMatchObject([{ rootId: second, status: "done" }]);
  });

  it("is pushed to the driver's page when a launched tree changes", async () => {
    const topics = createTopicRegistry();
    registerThreadTopic({
      topics,
      records: fx.records,
      registry: fx.registry,
      readModel: createReadModel({ ...fx, waits: fx.nodes.waits }),
      forkGroups: { of: async () => [] },
      sent: fx.nodes.sent,
      sources: createBackgroundSources(fx),
      log: fx.log,
      clock: () => fx.clock.now,
    });
    const seen: ServerMessage[] = [];
    const stop = await topics.start({ topic: "thread", id: DRIVER }, (message) => {
      seen.push(message);
    });
    const pushed = () =>
      seen.flatMap((message) =>
        message.type === "thread.header" ? [message.header.grow?.driver.progress] : [],
      );
    const tree = await launchTree("One", "c1");
    addNode(tree, "a");
    await eventually(() => expect(pushed().at(-1)).toMatchObject({ done: 0, total: 1 }));
    fx.records.updateThread({ id: "a", patch: { lifecycle: "completed" } });
    await eventually(() => expect(pushed().at(-1)).toMatchObject({ done: 1, total: 1 }));
    stop?.();
  });
});
