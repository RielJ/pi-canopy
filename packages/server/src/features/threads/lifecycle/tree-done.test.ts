/**
 * The HEAD hears once that its whole tree is finished, through a real server and Harness on temp
 * SQLite (thread-structure FR-L6).
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  SYNTHESIS_ENTRY_KIND,
  TREE_DONE_ENTRY_KIND,
} from "@pi-canopy/shared/threads/transcript-entries";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ThreadDocs } from "../thread-docs";
import { entriesOfKind, headLedTesting, type Booted } from "./head-led-testing";

const ctx = BACKGROUND_CONTEXT;
const { setUp, tearDown, boot, post, forkOf, feature } = headLedTesting("tree-done");

beforeEach(setUp);
afterEach(tearDown);

async function done(booted: Booted, threadId: string, summary = `${threadId} shipped`) {
  const res = await post(booted, `/threads/${threadId}/complete`, { summary });
  if (res.status !== 200)
    throw new Error(`complete ${threadId}: HTTP ${res.status} ${JSON.stringify(res.json)}`);
}

/** HEAD > A (Build) > B (Build): B sits below A, as a node waiting for A does. */
async function chain(booted: Booted, { headLed = true } = {}) {
  const { rootId, area } = await feature(booted, { headLed });
  const below = await forkOf(booted, area, "B");
  const projection = booted.threads.projection();
  await booted.server.harness.commit(async (tx) => {
    for (const id of [area, below]) {
      const thread = projection.thread(id);
      if (thread === undefined) throw new Error(`no thread ${id}`);
      (await tx.doc(ThreadDocs, id, thread.doc)).mode = "build";
    }
  }, ctx);
  return { rootId, a: area, b: below };
}

async function treeDone(booted: Booted, rootId: string) {
  return entriesOfKind(booted.server.harness, rootId, TREE_DONE_ENTRY_KIND);
}

describe("tree done (thread-structure FR-L6)", () => {
  it("tells the HEAD once when the last node below a Done node finishes", async () => {
    const booted = await boot();
    const { rootId, a, b } = await chain(booted);
    // The feature's Child (a second branch below A, from `feature`) finishes first.
    const child = booted.threads
      .projection()
      .threads()
      .find(({ doc }) => doc.title === "Child");
    if (child === undefined) throw new Error("no Child");
    await done(booted, child.id);
    await done(booted, a);
    expect(await treeDone(booted, rootId)).toEqual([]);
    await done(booted, b, "B shipped");
    const posted = await treeDone(booted, rootId);
    expect(posted).toHaveLength(1);
    expect(posted[0]?.data).toMatchObject({ fromThreadId: b, title: "B" });
    const text = JSON.stringify(posted[0]?.model);
    expect(text).toContain("Every node of your tree is finished");
    expect(text).toContain(`B (id ${b}): done`);
    // Tree-roles I11: a root with no handoff doc has no acceptance bar to check against.
    expect(text).toContain("Check the feature against your brief");
    expect(text).not.toContain("acceptance bar");
  });

  it("names the acceptance bar when the root has a handoff doc (tree-roles I11)", async () => {
    const booted = await boot();
    const { rootId, a, b } = await chain(booted);
    const root = booted.threads.projection().thread(rootId);
    if (root === undefined) throw new Error("no root");
    await booted.server.harness.commit(async (tx) => {
      (await tx.doc(ThreadDocs, rootId, root.doc)).handoff = {
        goal: "Dark mode",
        acceptanceBar: "AA contrast in both themes.",
      };
    }, ctx);
    const child = booted.threads
      .projection()
      .threads()
      .find(({ doc }) => doc.title === "Child");
    if (child === undefined) throw new Error("no Child");
    await done(booted, child.id);
    await done(booted, a);
    await done(booted, b);
    const text = JSON.stringify((await treeDone(booted, rootId))[0]?.model);
    expect(text).toContain("Check the feature against its acceptance bar");
  });

  it("puts the note in the HEAD's synthesis when the last node is its own child", async () => {
    const booted = await boot();
    const { rootId, a, b } = await chain(booted);
    const child = booted.threads
      .projection()
      .threads()
      .find(({ doc }) => doc.title === "Child");
    if (child === undefined) throw new Error("no Child");
    await done(booted, child.id);
    await done(booted, b);
    await done(booted, a);
    expect(await treeDone(booted, rootId)).toEqual([]);
    const synthesis = await entriesOfKind(booted.server.harness, rootId, SYNTHESIS_ENTRY_KIND);
    expect(synthesis).toHaveLength(1);
    expect(JSON.stringify(synthesis[0]?.model)).toContain("Every node of your tree is finished");
  });

  it("says nothing while a node is still open, or outside a head-led feature", async () => {
    const booted = await boot();
    const open = await chain(booted);
    await done(booted, open.a);
    await done(booted, open.b);
    // The feature's Child is still active.
    expect(await treeDone(booted, open.rootId)).toEqual([]);

    const driverLed = await chain(booted, { headLed: false });
    for (const each of booted.threads.projection().threads()) {
      if (each.doc.rootId !== driverLed.rootId || each.id === driverLed.rootId) continue;
      if (each.doc.lifecycle === "active") await done(booted, each.id);
    }
    expect(await treeDone(booted, driverLed.rootId)).toEqual([]);
  });
});
