/** A node that waits for one thing starts when it is handed over, while the other one works on. */
import type { JsonObject } from "@pi-canopy/shared/json";
import { RequestIdSchema } from "@pi-canopy/shared/route";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { continuedBy, type ThreadRecord } from "../../records/thread-records";
import {
  callTool,
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";
import { createCompleteNode } from "../../finish/complete-node";

/** A turn that runs until the test releases or aborts it. */
const HELD: ScriptedTurn = { steps: [{ kind: "hold" }], usage: null };

let fx: NodeFixture;
let calls = 0;
beforeEach(async () => {
  fx = await createNodeFixture();
  calls = 0;
  // The first turn of `colours`.
  fx.fake.script([HELD]);
});
afterEach(() => fx.close());

const call = (name: string, input: JsonObject, threadId = fx.headId) =>
  callTool(fx, { threadId, name, input, callId: `c${(calls += 1)}` });

function child(title: string): ThreadRecord {
  const found = fx.records
    .listThreads({ treeId: fx.headId, archived: true })
    .find((thread) => thread.title === title);
  if (found === undefined) throw new Error(`no child ${title}`);
  return found;
}

const heard = (title: string) => messagesTo(fx, child(title).id).join("\n---\n");

const gets = (title: string, text: string) =>
  vi.waitFor(() => expect(heard(title)).toContain(text), { timeout: 4000 });

const endTurn = (title: string) => {
  const { sessionId } = child(title);
  if (sessionId === null) throw new Error(`${title} has no session`);
  fx.fake.release({ sessionId });
};

const colours: JsonObject = { title: "colours", brief: "Pick them.", mode: "discuss" };
const page: JsonObject = {
  title: "page",
  brief: "Use them.",
  mode: "discuss",
  independent: true,
  waitsFor: [{ node: "colours", need: "the red", until: "handed_over" }],
};

const both = async () => {
  await call("propose_children", { children: [colours, page] });
  await gets("colours", "Pick them.");
};

describe("hand_over", () => {
  it("starts the waiting node while the other one works on, and sends it newer versions", async () => {
    await both();
    expect(heard("colours")).toContain("the red");
    expect(child("page").lifecycle).toBe("draft");

    const done = { result: "done", text: "Picked." };
    expect(await call("report", done, child("colours").id)).toMatchObject({
      kind: "error",
      text: expect.stringContaining('"page": the red'),
    });

    await call("hand_over", { to: "page", text: "It is #c00." }, child("colours").id);
    await gets("page", "It is #c00.");
    expect(heard("page")).toMatch(/^Use them\./);
    expect(child("colours").lifecycle).toBe("active");
    // Its branch starts without the other one's unfinished work.
    expect(continuedBy(child("page"))).toEqual([]);

    await call("hand_over", { to: "page", text: "Now it is #d00." }, child("colours").id);
    await gets("page", "Now it is #d00.");
    expect(await call("report", done, child("colours").id)).toMatchObject({ kind: "ok" });
  });

  it("tells a running node what it owes since a later call, and wants a new report", async () => {
    await call("propose_children", { children: [colours] });
    await gets("colours", "Pick them.");
    await call("report", { result: "done", text: "Picked." }, child("colours").id);
    await call("propose_children", { children: [page] });
    expect(child("colours")).toMatchObject({ lifecycle: "active", reportedAt: null });
    expect(child("page").handOvers).toEqual({ [child("colours").id]: "told" });
    expect(fx.nodes.outbox.isPending(child("colours").id)).toBe(true);
  });

  it("pauses the waiting node when the other one cannot, until its lead changes the wait", async () => {
    await both();
    await call("hand_over", { to: "page", cannot: "Nobody chose." }, child("colours").id);
    await vi.waitFor(() =>
      expect(messagesTo(fx, fx.headId).join("\n")).toMatch(/Nobody chose\.[^]*"page"/),
    );
    expect(child("page").lifecycle).toBe("draft");
    expect((await call("list_nodes", {})).text).toContain("cannot hand it over");

    await call("update_node", { threadId: "page", waitsFor: [] });
    await gets("page", "Use them.");
  });

  it("pauses the waiting node when the user marks the other one done", async () => {
    await both();
    endTurn("colours");
    const complete = createCompleteNode({
      ...fx.nodes,
      records: fx.records,
      worktrees: fx.worktrees,
      log: fx.log,
      summaryOf: async () => ({ ok: true, value: undefined }),
    });
    await vi.waitFor(() =>
      complete(child("colours").id, {
        requestId: RequestIdSchema.parse("done"),
        summary: "Good enough.",
      }),
    );
    await vi.waitFor(() =>
      expect(messagesTo(fx, fx.headId).join("\n")).toMatch(/did not hand over[^]*"page"/),
    );
    expect(child("page").lifecycle).toBe("draft");
  });
});
