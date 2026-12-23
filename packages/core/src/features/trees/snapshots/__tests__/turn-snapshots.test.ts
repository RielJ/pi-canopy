import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ReplyIdSchema,
  RequestIdSchema,
  SessionIdSchema,
  TurnIdSchema,
} from "@/features/harness/port/ids";
import { createNodeFixture, type NodeFixture } from "../../sessions/__tests__/node-testing";
import type { TurnSnapshots } from "../turn-snapshots";

const DAY = 24 * 60 * 60 * 1000;
/** A turn the test plays itself, without the harness. */
const turn = { sessionId: SessionIdSchema.parse("s"), turnId: TurnIdSchema.parse("u") };
const requestId = RequestIdSchema.parse("r-u");

let fx: NodeFixture;
beforeEach(async () => {
  fx = await createNodeFixture();
});
afterEach(() => fx.close());

let sent = 0;
async function send(text: string): Promise<void> {
  sent += 1;
  const delivered = await fx.nodes.outbox.deliver(fx.headId, {
    requestId: RequestIdSchema.parse(`r-${sent}`),
    parts: [{ type: "text", markdown: text }],
    whenBusy: "followUp",
  });
  if (!delivered.ok) throw new Error(delivered.error.message);
}

/** The node's recorded turns, once `count` of them have ended. */
async function turns(count: number): Promise<TurnSnapshots[]> {
  await expect
    .poll(() => fx.nodes.snapshots.list(fx.headId).filter((turn) => turn.after !== null).length)
    .toBe(count);
  return fx.nodes.snapshots.list(fx.headId);
}

const folder = (): string => {
  const path = fx.records.getThread(fx.headId)?.worktreePath;
  if (path === null || path === undefined) throw new Error("no worktree yet");
  return path;
};

const shadowRefs = async (): Promise<string[]> => {
  const root = join(fx.dataDir, "snapshots");
  const [id = ""] = await readdir(root);
  const out = fx.repo.git(`--git-dir=${join(root, id)}`, "for-each-ref", "--format=%(refname)");
  return out.split("\n").filter((ref) => ref !== "");
};

describe("turn snapshots", () => {
  it("records the folder before and after each turn of an editing node", async () => {
    await send("One");
    const [first] = await turns(1);
    expect(first).toMatchObject({ turn: 1, isPartial: false, before: { head: fx.baseSha } });
    expect(first?.after?.tree).toBe(first?.before.tree);

    await writeFile(join(folder(), "README.md"), "by hand\n");
    await send("Two");
    const [, second] = await turns(2);
    expect(second?.turn).toBe(2);
    expect(second?.before.tree).not.toBe(first?.after?.tree);
    expect(second?.after?.tree).toBe(second?.before.tree);
  });

  it("leaves the project's index and refs as they were", async () => {
    await send("One");
    await turns(1);
    const state = () => [fx.repo.git("for-each-ref"), fx.repo.git("ls-files", "--stage")];
    const before = state();
    await writeFile(join(folder(), "new.md"), "new\n");
    await send("Two");
    await turns(2);
    expect(state()).toEqual(before);
  });

  it("does not record a node that works in a folder it does not own", async () => {
    fx.records.createThread({
      id: "d",
      treeId: fx.headId,
      parentId: fx.headId,
      title: "d",
      kind: "side_quest",
      mode: "discuss",
    });
    await fx.nodes.snapshots.hold("d", requestId);
    fx.nodes.snapshots.onEvent("d", { type: "turnStarted", ...turn, requestId });
    await fx.nodes.snapshots.settled("d");
    expect(fx.nodes.snapshots.list("d")).toEqual([]);
  });

  it("records the end of a turn that outlived the server", async () => {
    await send("One");
    await turns(1);
    await fx.nodes.snapshots.hold(fx.headId, requestId);
    fx.nodes.snapshots.onEvent(fx.headId, { type: "turnStarted", ...turn, requestId });
    await fx.nodes.snapshots.settled(fx.headId);
    const { nodes } = await fx.restart();
    await writeFile(join(folder(), "late.md"), "late\n");
    nodes.snapshots.onEvent(fx.headId, {
      type: "turnEnded",
      ...turn,
      outcome: { kind: "completed" },
    });
    const last = (await turns(2))[1];
    expect(last?.after?.tree).not.toBe(last?.before.tree);
  });

  it("marks a turn that called a tool before its folder was recorded", async () => {
    await send("One");
    await turns(1);
    const { snapshots } = fx.nodes;
    snapshots.onEvent(fx.headId, { type: "turnStarted", ...turn, requestId });
    snapshots.onEvent(fx.headId, {
      type: "toolCallStarted",
      ...turn,
      replyId: ReplyIdSchema.parse("p"),
      part: 0,
      call: {
        type: "toolCall",
        id: "c",
        name: "edit",
        kind: "edit",
        paths: [],
        argsSummary: "",
        args: {},
        status: "running",
      },
    });
    snapshots.onEvent(fx.headId, { type: "turnEnded", ...turn, outcome: { kind: "completed" } });
    expect((await turns(2)).map(({ isPartial }) => isPartial)).toEqual([false, true]);
  });

  it("keeps a tree's snapshots until 30 days after it was archived", async () => {
    await send("One");
    await turns(1);
    const { snapshots } = fx.nodes;
    fx.clock.now += 60 * DAY;
    await snapshots.sweep();
    expect(await shadowRefs()).toHaveLength(2);

    fx.records.updateThread({ id: fx.headId, patch: { archived: true } });
    await snapshots.sweep();
    fx.clock.now += 29 * DAY;
    await snapshots.sweep();
    expect(snapshots.list(fx.headId)).toHaveLength(1);
    fx.clock.now += 2 * DAY;
    await snapshots.sweep();
    expect(snapshots.list(fx.headId)).toEqual([]);
    expect(await shadowRefs()).toEqual([]);
  });
});
