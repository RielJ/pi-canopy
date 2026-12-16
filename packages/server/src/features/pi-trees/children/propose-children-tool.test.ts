import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  memoryNodeEngine,
  memoryTreeStore,
  type MemoryTreeStore,
} from "@/features/engine/ports/testing/memory-ports";
import type { NodeRecord, TreeStore } from "@/features/engine/ports/tree-store";
import type { CanopyToolResult } from "@/features/engine/tools/canopy-tool";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { TreeRows } from "../tree-rows";
import { sqliteTreeStore } from "../tree-store-sqlite";
import { childKey, PiChildDocs, settleChild, WAVE_CAP } from "./children";
import { createChildTools } from "./propose-children-tool";

const tools = createChildTools();

async function call(
  store: TreeStore,
  name: string,
  args: unknown,
  nodeId: string,
  toolCallId = "c1",
): Promise<CanopyToolResult> {
  const tool = tools.find((candidate) => candidate.name === name);
  if (tool === undefined) throw new Error(`no tool ${name}`);
  return tool.run(
    args,
    { nodeId, toolCallId, now: () => 5 },
    { store, engine: memoryNodeEngine() },
  );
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

describe("propose_children (memory store)", () => {
  let store: MemoryTreeStore;
  const head: NodeRecord = {
    id: "h",
    treeId: "h",
    parentId: undefined,
    projectId: "p1",
    title: "HEAD",
    role: "feature_head",
  };

  beforeEach(() => {
    store = memoryTreeStore();
    store.addNode(head);
  });

  async function idOf(title: string): Promise<string> {
    const found = (await store.members("h")).find((node) => node.title === title);
    if (found === undefined) throw new Error(`no node ${title}`);
    return found.id;
  }

  it("adds the children and starts the ones with nothing to wait for", async () => {
    const result = await call(
      store,
      "propose_children",
      {
        children: [
          child("API"),
          child("UI", { dependsOnTitles: ["API"] }),
          child("Plan", { mode: "discuss", lead: true }),
        ],
      },
      "h",
    );

    expect(result.isError).toBe(false);
    const members = await store.members("h");
    expect(members.map((node) => [node.title, node.role, node.parentId])).toEqual([
      ["HEAD", "feature_head", undefined],
      ["API", "feature_build", "h"],
      ["UI", "feature_build", "h"],
      ["Plan", "sub_head", "h"],
    ]);
    expect(store.outbox.map((sent) => [sent.nodeId, sent.text])).toEqual([
      [await idOf("API"), "Do API."],
      [await idOf("Plan"), "Do Plan."],
    ]);
    expect(text(result)).toContain(`"UI": waits on API`);
  });

  it("starts at most the wave cap and fills a slot when a child settles", async () => {
    const titles = Array.from({ length: WAVE_CAP + 2 }, (_, index) => `C${index + 1}`);
    await call(store, "propose_children", { children: titles.map((title) => child(title)) }, "h");
    expect(store.outbox).toHaveLength(WAVE_CAP);

    await store.transact((tx) => idOf("C1").then((id) => settleChild(tx, id)));

    expect(store.outbox.map((sent) => sent.text)).toEqual([
      ...titles.slice(0, WAVE_CAP).map((title) => `Do ${title}.`),
      `Do C${WAVE_CAP + 1}.`,
    ]);
  });

  it("unblocks only direct dependents when a child settles", async () => {
    await call(
      store,
      "propose_children",
      {
        children: [
          child("A"),
          child("B", { dependsOnTitles: ["A"] }),
          child("C", { dependsOnTitles: ["B"] }),
        ],
      },
      "h",
    );
    const [a, b] = [await idOf("A"), await idOf("B")];

    const started = await store.transact((tx) => settleChild(tx, a));

    expect(started).toEqual([b]);
    expect(store.outbox.map((sent) => sent.text)).toEqual(["Do A.", "Do B."]);
    const c = await store.read(PiChildDocs, childKey("h", await idOf("C")));
    expect(c?.state).toBe("waiting");
  });

  it("depends on children from an earlier call by title", async () => {
    await call(store, "propose_children", { children: [child("A")] }, "h", "c1");
    await call(
      store,
      "propose_children",
      {
        children: [child("B", { dependsOnTitles: ["A"] })],
      },
      "h",
      "c2",
    );

    const b = await store.read(PiChildDocs, childKey("h", await idOf("B")));
    expect(b).toMatchObject({ dependsOn: [await idOf("A")], state: "waiting", order: 1 });
  });

  it("refuses cycles, unknown titles, reused titles and non-leads, adding nothing", async () => {
    const refusals: [unknown, string, string][] = [
      [
        {
          children: [
            child("A", { dependsOnTitles: ["B"] }),
            child("B", { dependsOnTitles: ["A"] }),
          ],
        },
        "h",
        "wait on each other: A, B",
      ],
      [
        { children: [child("A", { dependsOnTitles: ["Z"] })] },
        "h",
        `none of your children is titled "Z"`,
      ],
      [{ children: [child("A", { dependsOnTitles: ["A"] })] }, "h", "cannot wait on itself"],
    ];
    for (const [args, nodeId, message] of refusals) {
      const result = await call(store, "propose_children", args, nodeId);
      expect({ isError: result.isError, text: text(result) }).toEqual({
        isError: true,
        text: expect.stringContaining(message),
      });
    }
    expect(await store.members("h")).toEqual([head]);

    await call(store, "propose_children", { children: [child("A")] }, "h", "first");
    const again = await call(store, "propose_children", { children: [child("A")] }, "h", "second");
    expect(text(again)).toContain(`already have children titled "A"`);

    const builder = (await store.members("h"))[1];
    const nested = await call(
      store,
      "propose_children",
      { children: [child("X")] },
      builder?.id ?? "",
    );
    expect(text(nested)).toContain("Only a tree's HEAD or a sub-head");
    expect(await store.members("h")).toHaveLength(2);
  });

  it("answers a replayed call with its first result and adds nothing", async () => {
    const first = await call(store, "propose_children", { children: [child("A")] }, "h", "same");
    const again = await call(store, "propose_children", { children: [child("A")] }, "h", "same");

    expect(again).toEqual(first);
    expect(await store.members("h")).toHaveLength(2);
    expect(store.outbox).toHaveLength(1);
  });

  it("lists the nodes below the caller with what each waits on", async () => {
    await call(
      store,
      "propose_children",
      {
        children: [child("A"), child("B", { dependsOnTitles: ["A"] })],
      },
      "h",
    );

    const listed = text(await call(store, "list_nodes", {}, "h"));

    expect(listed).toBe(
      [`- ${await idOf("A")} "A" [started]`, `- ${await idOf("B")} "B" [waiting, waits on A]`].join(
        "\n",
      ),
    );
  });
});

describe("propose_children (canopy.sqlite)", () => {
  let db: Store;
  afterEach(() => db.close());

  it("writes node rows, child documents and outbox prompts in one transaction", async () => {
    db = await openStore({
      path: IN_MEMORY,
      onListenerError: (error) => {
        throw error;
      },
    });
    const rows = new TreeRows(db, { legacyMaxTreeId: () => 0, now: () => 1 });
    const { tree, root } = rows.createTree({
      projectId: "p1",
      engine: "pi",
      title: "Tree",
      root: { role: "plain_root", title: "Root", cwd: "/repo" },
    });
    const trees = sqliteTreeStore({ store: db, rows, now: () => 1 });
    const commits: string[][] = [];
    db.subscribe((batch) => commits.push(batch.map((change) => change.table)));

    await call(
      trees,
      "propose_children",
      {
        children: [child("A"), child("B", { dependsOnTitles: ["A"] })],
      },
      root.id,
    );

    const nodes = rows.nodes(tree.id);
    expect(nodes.map((node) => [node.nodeNo, node.title, node.role, node.cwd])).toEqual([
      [1, "Root", "plain_root", "/repo"],
      // A child gets its folder when it first opens (`prepareNodeFolder`).
      [2, "A", "plain_build", undefined],
      [3, "B", "plain_build", undefined],
    ]);
    const outbox = db.db
      .prepare("SELECT node_id, request_id FROM outbox ORDER BY id")
      .all()
      .map((raw) => z.object({ node_id: z.string(), request_id: z.string() }).parse(raw));
    expect(outbox).toEqual([{ node_id: nodes[1]?.id, request_id: `child-start:${nodes[1]?.id}` }]);
    // One commit carried the rows, the documents and the outbox row.
    expect(commits).toHaveLength(1);
    expect(new Set(commits[0])).toEqual(new Set(["nodes", "docs", "outbox"]));
  });
});
