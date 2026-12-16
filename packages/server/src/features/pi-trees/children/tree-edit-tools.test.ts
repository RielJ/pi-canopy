import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type MemoryNodeEngine,
  memoryNodeEngine,
  memoryTreeStore,
  type MemoryTreeStore,
} from "@/features/engine/ports/testing/memory-ports";
import type { NodeRecord } from "@/features/engine/ports/tree-store";
import type { CanopyToolCall, CanopyToolResult } from "@/features/engine/tools/canopy-tool";
import { ToolRouter } from "@/features/engine/tools/tool-router";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { sqliteToolCallLog } from "../tool-call-log";
import { TreeRows } from "../tree-rows";
import { sqliteTreeStore } from "../tree-store-sqlite";
import { childKey, type PiChild, PiChildDocs, settleChild } from "./children";
import { createChildTools } from "./propose-children-tool";
import { createTreeEditTools, REMOVE_STARTED_REASON } from "./tree-edit-tools";

const tools = [...createChildTools(), ...createTreeEditTools()];

function toolNamed(name: string) {
  const tool = tools.find((candidate) => candidate.name === name);
  if (tool === undefined) throw new Error(`no tool ${name}`);
  return tool;
}

function text(result: CanopyToolResult): string {
  return result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

const child = (title: string, extra: Record<string, unknown> = {}) => ({
  title,
  brief: `Do ${title}.`,
  mode: "build",
  ...extra,
});

describe("tree edits on a pi tree (memory store)", () => {
  let store: MemoryTreeStore;
  let engine: MemoryNodeEngine;
  let calls = 0;
  const head: NodeRecord = {
    id: "h",
    treeId: "h",
    parentId: undefined,
    projectId: "p1",
    title: "HEAD",
    role: "feature_head",
  };

  const callOf = (nodeId: string, approved = false): CanopyToolCall => {
    calls += 1;
    return { nodeId, toolCallId: `c${calls}`, now: () => 5, ...(approved ? { approved } : {}) };
  };

  function run(name: string, args: unknown, nodeId = "h", approved = false) {
    return toolNamed(name).run(args, callOf(nodeId, approved), { store, engine });
  }

  async function id(title: string): Promise<string> {
    const found = (await store.members("h")).find((node) => node.title === title);
    if (found === undefined) throw new Error(`no node ${title}`);
    return found.id;
  }

  async function doc(title: string): Promise<PiChild | undefined> {
    return store.read(PiChildDocs, childKey("h", await id(title)));
  }

  const sentTo = async (title: string) => {
    const nodeId = await id(title);
    return store.outbox.filter((sent) => sent.nodeId === nodeId);
  };

  beforeEach(async () => {
    calls = 0;
    store = memoryTreeStore();
    engine = memoryNodeEngine();
    store.addNode(head);
    // A and Lead start; B waits on A.
    await run("propose_children", {
      children: [
        child("A"),
        child("B", { dependsOnTitles: ["A"] }),
        child("Lead", { mode: "discuss", lead: true }),
      ],
    });
  });

  describe("remove_node", () => {
    it("drops a node that has not started without asking", async () => {
      const remove = toolNamed("remove_node");
      const args = { threadId: await id("B"), reason: "not needed" };
      expect(await remove.approval?.(args, callOf("h"), { store, engine })).toBeUndefined();
      const result = await run("remove_node", args);
      expect(text(result)).toBe('Removed "B".');
      expect((await doc("B"))?.state).toBe("dropped");
      expect(engine.aborted).toEqual([]);
    });

    it("asks before dropping started work, and stops it once approved", async () => {
      const a = await id("A");
      engine.setState(a, "running");
      const args = { threadId: `thread:${a}`, reason: "wrong approach" };
      const request = await toolNamed("remove_node").approval?.(args, callOf("h"), {
        store,
        engine,
      });
      expect(request).toEqual({
        callId: "c2",
        tool: "remove_node",
        reason: REMOVE_STARTED_REASON,
        detail: `thread:${a}: wrong approach`,
      });

      const unapproved = await run("remove_node", args);
      expect(unapproved.isError).toBe(true);
      expect(text(unapproved)).toContain('"A" started since you called');
      expect((await doc("A"))?.state).toBe("started");

      const result = await run("remove_node", args, "h", true);
      expect(text(result)).toBe('Removed "A".\nStopped: "A".\nStarted: "B".');
      expect((await doc("A"))?.state).toBe("dropped");
      expect(engine.aborted).toEqual([a]);
      // A dropped dependency holds nothing up.
      expect((await doc("B"))?.state).toBe("started");
    });

    it("drops the subtree below the node and keeps what is done", async () => {
      const lead = await id("Lead");
      await run("propose_children", { children: [child("X"), child("Y")] }, lead);
      const x = await id("X");
      await store.transact((tx) => settleChild(tx, x));
      expect((await doc("X"))?.state).toBe("done");
      const result = await run("remove_node", { threadId: lead, reason: "merged" }, "h", true);
      expect(text(result)).toBe('Removed "Lead" and 1 node(s) below it.\nStopped: "Lead", "Y".');
      expect([
        (await doc("Lead"))?.state,
        (await doc("X"))?.state,
        (await doc("Y"))?.state,
      ]).toEqual(["dropped", "done", "dropped"]);
    });

    it("refuses a done node, a node outside the editor's subtree, and a non-lead editor", async () => {
      await store.transact((tx) => settleChild(tx, "h.1"));
      expect(text(await run("remove_node", { threadId: "h.1", reason: "x" }))).toBe(
        '"A" is already done; it cannot change.',
      );
      const lead = await id("Lead");
      expect(text(await run("remove_node", { threadId: await id("B"), reason: "x" }, lead))).toBe(
        `No node below you is ${await id("B")}. Call list_nodes for the ids.`,
      );
      expect(text(await run("remove_node", { threadId: "h.3", reason: "x" }, "h.1"))).toBe(
        "Only a tree's HEAD or a sub-head edits nodes below it.",
      );
    });
  });

  describe("move_node", () => {
    it("refuses a node with sibling dependencies until update_node clears them", async () => {
      const lead = await id("Lead");
      const refused = await run("move_node", { threadId: "B", parentId: lead });
      expect(text(refused)).toBe(
        '"B" has sibling dependencies: it waits on "A". Dependencies stay between siblings: ' +
          "clear them with update_node first, then move it.",
      );
      expect(text(await run("move_node", { threadId: "A", parentId: lead }))).toContain(
        '"B" wait(s) on it',
      );

      expect(text(await run("update_node", { threadId: "B", dependsOn: [] }))).toBe(
        'Updated "B": dependsOn. It starts now.',
      );
      const moved = await run("move_node", { threadId: "B", parentId: `thread:${lead}` });
      expect(text(moved)).toBe(
        'Moved "B" under "Lead". It keeps its session; its next message says so.',
      );
      expect((await store.node(await id("B")))?.parentId).toBe(lead);
      expect((await doc("B"))?.parentId).toBe(lead);
      expect((await sentTo("B")).at(-1)).toMatchObject({
        kind: "prompt",
        whenBusy: "followUp",
        text: '[moved by "HEAD"] You now report to "Lead".',
      });
    });

    it("refuses a move under the node itself, below it, or where it already is", async () => {
      const lead = await id("Lead");
      await run("propose_children", { children: [child("X")] }, lead);
      expect(text(await run("move_node", { threadId: "Lead", parentId: "X" }))).toBe(
        '"Lead" cannot move under itself or a node below it.',
      );
      expect(text(await run("move_node", { threadId: "Lead", parentId: "HEAD" }))).toBe(
        '"Lead" is already under "HEAD".',
      );
      expect(text(await run("move_node", { threadId: "X", parentId: "h" }))).toBe(
        'Moved "X" under "HEAD". It keeps its session; its next message says so.',
      );
    });
  });

  describe("update_node", () => {
    it("renames a node, row and document, but not onto a sibling's title", async () => {
      expect(text(await run("update_node", { threadId: "A", title: "B" }))).toBe(
        'A sibling of "A" is already titled "B".',
      );
      expect(text(await run("update_node", { threadId: "A", title: "API" }))).toBe(
        'Updated "API": title.',
      );
      expect((await store.node("h.1"))?.title).toBe("API");
      expect((await store.read(PiChildDocs, childKey("h", "h.1")))?.title).toBe("API");
    });

    it("gives a waiting node its new brief quietly and a started one a message", async () => {
      await run("update_node", { threadId: "B", brief: "Do B better." });
      expect((await doc("B"))?.brief).toBe("Do B better.");
      expect(await sentTo("B")).toEqual([]);

      const result = await run("update_node", { threadId: "A", brief: "Do A better." });
      expect(text(result)).toBe(
        'Updated "A": brief. It started, so its next message says what changed.',
      );
      expect((await sentTo("A")).at(-1)).toMatchObject({
        requestId: "node-update:h:c3",
        whenBusy: "followUp",
        text: '[update from "HEAD"] Your brief changed. The whole new brief:\n\nDo A better.',
      });
    });

    it("changes what a waiting node depends on, without cycles and only among siblings", async () => {
      await run("propose_children", {
        children: [child("C"), child("D", { dependsOnTitles: ["B"] })],
      });
      expect(text(await run("update_node", { threadId: "A", dependsOn: ["C"] }))).toBe(
        '"A" already started; dependsOn only gates the start.',
      );
      expect(text(await run("update_node", { threadId: "B", dependsOn: ["D"] }))).toBe(
        '"D" already waits on "B".',
      );
      expect(text(await run("update_node", { threadId: "B", dependsOn: ["B"] }))).toBe(
        '"B" cannot wait on itself.',
      );
      const lead = await id("Lead");
      await run("propose_children", { children: [child("X")] }, lead);
      expect(text(await run("update_node", { threadId: "B", dependsOn: ["X"] }))).toBe(
        '"X" is not a sibling of "B".',
      );
      expect(text(await run("update_node", { threadId: "B", dependsOn: ["A", "C"] }))).toBe(
        'Updated "B": dependsOn.',
      );
      expect((await doc("B"))?.dependsOn).toEqual([await id("A"), await id("C")]);
    });

    it("adds owns to a Build node and tells it when it started", async () => {
      expect(text(await run("update_node", { threadId: "Lead", owns: ["src/a.ts"] }))).toBe(
        '"Lead" is not a Build node.',
      );
      await run("update_node", { threadId: "A", owns: ["src/a.ts"] });
      const again = await run("update_node", { threadId: "A", owns: ["src/a.ts", "src/b"] });
      expect(text(again)).toBe(
        'Updated "A": owns (+src/b). It started, so its next message says what changed.',
      );
      expect((await doc("A"))?.ownsGranted).toEqual(["src/a.ts", "src/b"]);
      expect((await sentTo("A")).at(-1)?.text).toBe(
        '[update from "HEAD"] You now also own: src/b. Edit these paths as part of your brief.',
      );
    });
  });
});

describe("tree edits on a pi tree (canopy.sqlite, through the router)", () => {
  let db: Store;
  afterEach(() => db.close());

  it("answers a replayed call from the log and writes nothing twice", async () => {
    db = await openStore({
      path: IN_MEMORY,
      onListenerError: (error) => {
        throw error;
      },
    });
    const rows = new TreeRows(db, { legacyMaxTreeId: () => 0, now: () => 1 });
    const { root } = rows.createTree({
      projectId: "p1",
      engine: "pi",
      title: "Tree",
      root: { role: "plain_root", title: "Root", cwd: "/repo" },
    });
    const trees = sqliteTreeStore({ store: db, rows, now: () => 1 });
    const asked: string[] = [];
    const router = new ToolRouter({
      store: trees,
      engine: memoryNodeEngine(),
      log: sqliteToolCallLog({ store: db, trees, now: () => 1 }),
      toolsFor: () => tools,
      approve: async ({ request }) => {
        asked.push(request.detail);
        return { approved: true };
      },
    });
    const send = (name: string, rawArgs: unknown, toolCallId: string) =>
      router.call({ name, rawArgs, call: { nodeId: root.id, toolCallId, now: () => 1 } });
    const outboxRows = () => db.db.prepare("SELECT request_id FROM outbox").all().length;

    await send("propose_children", { children: [child("A"), child("B")] }, "c1");
    const [a] = rows.nodes(root.treeId).slice(1);
    if (a === undefined) throw new Error("no child");
    const update = { threadId: a.id, title: "API", brief: "Do API." };
    const first = await send("update_node", update, "c2");
    const before = outboxRows();
    const again = await send("update_node", update, "c2");
    expect(again).toEqual(first);
    expect(outboxRows()).toBe(before);
    expect(rows.node(a.id)?.title).toBe("API");

    const removal = { threadId: a.id, reason: "done elsewhere" };
    const removed = await send("remove_node", removal, "c3");
    expect(text(removed)).toBe('Removed "API".\nStopped: "API".');
    expect(asked).toEqual([`${a.id}: done elsewhere`]);
    expect(await send("remove_node", removal, "c3")).toEqual(removed);
    expect(asked).toHaveLength(1);
  });
});
