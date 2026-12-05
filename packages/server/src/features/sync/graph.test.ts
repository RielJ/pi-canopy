/** `buildGraph` and `diffGraph` over a fake projection (FR-3, FR-13). */
import type { ConversationId, ModelRef } from "@earendil-works/pi-durable";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { describe, expect, it } from "vitest";
import { IDLE_RUNTIME } from "@/features/threads/lifecycle/derive-status";
import type { ProjectedThread, ThreadProjection } from "@/features/threads/views/projection";
import type { ForkGroup } from "@pi-canopy/shared/threads/fork-group";
import {
  buildGraph,
  chainOf,
  diffGraph,
  EMPTY_GRAPH,
  gateOf,
  scopeGraph,
  treeNumbers,
  waitingOnOf,
} from "./graph";

function doc(overrides: Partial<ThreadDoc>): ThreadDoc {
  return {
    kind: "fork",
    title: "t",
    rootId: "1",
    parentId: "1",
    forkGroupId: null,
    anchorEntryId: null,
    brief: null,
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    dependsOn: [],
    summary: null,
    dropReason: null,
    createdAt: 0,
    ...overrides,
  };
}

function projectionOf(threads: readonly ProjectedThread[]): ThreadProjection {
  const byId = new Map(threads.map((thread) => [thread.id, thread]));
  const idle: ThreadStatus = { kind: "idle" };
  return {
    ready: async () => undefined,
    thread: (id) => byId.get(id),
    threads: () => threads,
    status: (id) => (byId.has(id) ? idle : undefined),
    runtime: () => IDLE_RUNTIME,
    subscribe: () => () => undefined,
    setRuntimeSource: () => undefined,
    runtimeReady: async () => undefined,
    forkGroups: () => [],
    forkGroup: () => undefined,
    runtimeChanged: () => undefined,
    track: async () => undefined,
    stop: () => undefined,
  };
}

/** Durable ids are positive safe integers. */
function isConversationId(value: number): value is ConversationId {
  return Number.isSafeInteger(value) && value > 0;
}

function conversationIdOf(value: number): ConversationId {
  if (!isConversationId(value)) throw new Error(`not a conversation id: ${value}`);
  return value;
}

function thread(
  id: string,
  overrides: Partial<ThreadDoc>,
  messageCount = 1,
  model?: ModelRef,
): ProjectedThread {
  return {
    id,
    conversationId: conversationIdOf(Number(id)),
    doc: doc(overrides),
    messageCount,
    lastActivityAt: 0,
    model,
  };
}

/** The FR-14 footer as the sync feature builds it: the thread's model, else the default. */
const options = {
  modelShortName: (model: ModelRef | undefined) => model?.modelId ?? "opus-5-5",
};

describe("buildGraph", () => {
  // 1 is the head. 4 depends on 2 and 3; 3 depends on 2 (a diamond); 5 depends on 4 but is done.
  const threads = [
    thread("1", { kind: "head", parentId: null }),
    thread("2", {}, 0),
    thread("3", { dependsOn: ["2"] }),
    thread("4", { dependsOn: ["2", "3"] }),
    thread("5", { dependsOn: ["4"], lifecycle: "completed" }),
    thread("6", { dependsOn: ["2"], deletedAt: 1 }),
    thread("7", { rootId: "7", kind: "head", parentId: null }),
  ];
  const graph = buildGraph(projectionOf(threads), options);

  it("counts the threads that depend on it directly, without done or deleted ones", () => {
    const unblocks = Object.fromEntries([...graph.nodes.values()].map((n) => [n.id, n.unblocks]));
    expect(unblocks).toEqual({ "1": 0, "2": 2, "3": 1, "4": 0, "5": 0, "7": 0 });
  });

  it("does not cascade: a chain or a done thread in between counts only the next thread", () => {
    // 2 waits on 1 and 3 on 2: 1 unblocks 2 only. 5 waits on 4, which is done: 4 unblocks 0.
    const built = buildGraph(
      projectionOf([
        thread("1", {}),
        thread("2", { dependsOn: ["1"] }),
        thread("3", { dependsOn: ["2"] }),
        thread("4", { dependsOn: ["1"], lifecycle: "completed" }),
        thread("5", { dependsOn: ["4"] }),
      ]),
      options,
    );
    const unblocks = Object.fromEntries([...built.nodes.values()].map((n) => [n.id, n.unblocks]));
    expect(unblocks).toEqual({ "1": 1, "2": 1, "3": 0, "4": 1, "5": 0 });
  });

  it("gives a dropped thread unblocks 0 and does not count or pass through it (FR-13)", () => {
    // Chain A(1)→B(2)→C(3): B depends on A, C depends on B. B is dropped.
    const chain = [
      thread("1", {}),
      thread("2", { dependsOn: ["1"], lifecycle: "dropped" }),
      thread("3", { dependsOn: ["2"], lifecycle: "draft" }),
      // 4 depends on 1 directly and still waits on it.
      thread("4", { dependsOn: ["1"] }),
    ];
    const built = buildGraph(projectionOf(chain), options);
    const unblocks = Object.fromEntries([...built.nodes.values()].map((n) => [n.id, n.unblocks]));
    expect(unblocks).toEqual({ "1": 1, "2": 0, "3": 0, "4": 0 });
  });

  it("draws and counts dependencies on non-siblings: a cousin and the parent (FR-11, FR-13)", () => {
    // Root 1 has branches 2 and 3; 4 is a branch of 3. 2 depends on its cousin 4; 4 on its parent 3.
    const tree = buildGraph(
      projectionOf([
        thread("1", { kind: "head", parentId: null }),
        thread("2", { dependsOn: ["4"] }),
        thread("3", {}),
        thread("4", { parentId: "3", dependsOn: ["3"] }),
      ]),
      options,
    );
    const unblocks = Object.fromEntries([...tree.nodes.values()].map((n) => [n.id, n.unblocks]));
    expect(unblocks).toEqual({ "1": 0, "2": 0, "3": 1, "4": 1 });
    expect([...tree.edges.keys()].filter((id) => id.startsWith("dependency:")).sort()).toEqual([
      "dependency:3:4",
      "dependency:4:2",
    ]);
  });

  it("labels heads, drafts and threads, and leaves deleted threads and their edges out", () => {
    const labels = Object.fromEntries([...graph.nodes.values()].map((n) => [n.id, n.label]));
    expect(labels).toEqual({
      "1": "HEAD",
      "2": "DRAFT",
      "3": "THREAD",
      "4": "THREAD",
      "5": "THREAD",
      "7": "HEAD",
    });
    expect([...graph.edges.keys()].filter((id) => id.includes(":6"))).toEqual([]);
    expect(graph.edges.get("dependency:2:3")).toEqual({
      id: "dependency:2:3",
      kind: "dependency",
      source: "2",
      target: "3",
    });
    expect(graph.edges.get("parent:1:2")?.kind).toBe("parent");
  });

  it("names each thread's own model on its card (FR-14)", () => {
    const models = buildGraph(
      projectionOf([
        thread("1", { kind: "head", parentId: null }, 1, { provider: "a", modelId: "luna" }),
        thread("2", {}, 1, { provider: "b", modelId: "sonnet" }),
        thread("3", {}),
      ]),
      options,
    );
    const names = Object.fromEntries(
      [...models.nodes.values()].map((n) => [n.id, n.modelShortName]),
    );
    expect(names).toEqual({ "1": "luna", "2": "sonnet", "3": "opus-5-5" });
  });

  it("puts short ids, tags and auto-start on each card (W11.1, FR-11a, FR-12a)", () => {
    const cards = buildGraph(
      projectionOf([
        thread("10001", { kind: "head", parentId: null, rootId: "10001" }),
        thread("10002", { rootId: "10001", tags: ["api"], autoStart: true }),
        thread("20001", { kind: "head", parentId: null, rootId: "20001" }),
      ]),
      options,
    );
    const fields = [...cards.nodes.values()].map(({ id, shortId, tags, autoStart }) => ({
      id,
      shortId,
      tags,
      autoStart,
    }));
    expect(fields).toEqual([
      { id: "10001", shortId: "10001", tags: [], autoStart: false },
      { id: "10002", shortId: "10002", tags: ["api"], autoStart: true },
      { id: "20001", shortId: "2000", tags: [], autoStart: false },
    ]);
  });

  it("puts the brief's first line on the card as its goal (thread-structure FR-G4)", () => {
    const goals = buildGraph(
      projectionOf([
        thread("1", { kind: "head", parentId: null }),
        thread("2", { brief: "\n  Add the parser.  \nThen wire it in." }),
        thread("3", { brief: "   " }),
      ]),
      options,
    );
    expect(goals.nodes.get("1")?.goal).toBeUndefined();
    expect(goals.nodes.get("2")?.goal).toBe("Add the parser.");
    expect(goals.nodes.get("3")?.goal).toBeUndefined();
  });

  it("counts the reopens a verdict made, not the one that stopped it (thread-structure FR-G6)", () => {
    const verdict = (tag: "tests" | "scope", n: number) => ({
      tag,
      feedback: "fix",
      at: n,
      requestId: `v${n}`,
    });
    const graph = buildGraph(
      projectionOf([
        thread("1", { kind: "head", parentId: null }),
        thread("2", { verdicts: [verdict("tests", 1)] }),
        thread("3", { verdicts: [verdict("tests", 1), verdict("tests", 2)] }),
      ]),
      options,
    );
    expect(graph.nodes.get("1")?.reopens).toBeUndefined();
    expect(graph.nodes.get("2")?.reopens).toBe(1);
    expect(graph.nodes.get("3")?.reopens).toBe(1);
  });

  it("scopes to one root and diffs to a patch", () => {
    const scoped = scopeGraph(graph, "7");
    expect([...scoped.nodes.keys()]).toEqual(["7"]);
    const reset = diffGraph({ before: EMPTY_GRAPH, after: scoped, rootId: "7", reset: true });
    expect(reset).toMatchObject({ rootId: "7", reset: true, removeNodeIds: [] });
    expect(diffGraph({ before: scoped, after: scoped, rootId: "7", reset: false })).toBeUndefined();
    const removed = diffGraph({ before: graph, after: scoped, rootId: undefined, reset: false });
    expect(removed?.removeNodeIds).toEqual(["1", "2", "3", "4", "5"]);
    expect(removed?.upsertNodes).toEqual([]);
  });
});

describe("archivedInTree", () => {
  // 1 is the head; 2 is its branch and 3 is a branch of 2. 4 heads another tree.
  const tree = (rootArchived: boolean) => [
    thread("1", { kind: "head", parentId: null, archived: rootArchived }),
    thread("2", {}),
    thread("3", { parentId: "2" }),
    thread("4", { rootId: "4", kind: "head", parentId: null }),
  ];

  it("marks every node under an archived ancestor, and patches them all when it changes", () => {
    const before = buildGraph(projectionOf(tree(false)), options);
    const after = buildGraph(projectionOf(tree(true)), options);
    const inTree = (graph: typeof after) =>
      Object.fromEntries([...graph.nodes.values()].map((n) => [n.id, n.archivedInTree]));
    expect(inTree(before)).toEqual({ "1": false, "2": false, "3": false, "4": false });
    expect(inTree(after)).toEqual({ "1": true, "2": true, "3": true, "4": false });

    const patch = diffGraph({ before, after, rootId: undefined, reset: false });
    expect(patch?.upsertNodes.map((n) => [n.id, n.archived, n.archivedInTree])).toEqual([
      ["1", true, true],
      ["2", false, true],
      ["3", false, true],
    ]);
    const back = diffGraph({ before: after, after: before, rootId: undefined, reset: false });
    expect(back?.upsertNodes.map((n) => [n.id, n.archivedInTree])).toEqual([
      ["1", false],
      ["2", false],
      ["3", false],
    ]);
  });
});

describe("waitsFor (multi-tree Grow FR-V3)", () => {
  const head = (id: string, overrides: Partial<ThreadDoc> = {}) =>
    thread(id, { kind: "head", rootId: id, parentId: null, title: `Tree ${id}`, ...overrides });

  function waits(trees: ProjectedThread[]) {
    const graph = buildGraph(projectionOf(trees), options);
    return Object.fromEntries([...graph.nodes.values()].map((n) => [n.id, n.waitsFor]));
  }

  it("marks a waiting HEAD with its open blockers and draws no edge to them", () => {
    const trees = [
      head("1"),
      head("2", { waitsOn: ["1"] }),
      thread("3", { rootId: "2", parentId: "2" }),
    ];
    expect(waits(trees)).toEqual({
      "1": undefined,
      "2": { status: "waiting", trees: [{ rootId: "1", title: "Tree 1" }] },
      "3": undefined,
    });
    const graph = buildGraph(projectionOf(trees), options);
    expect([...graph.edges.values()].map((e) => [e.source, e.target])).toEqual([["2", "3"]]);
  });

  it("names a blocker closed without merging, and clears once every blocker merged", () => {
    const closed = {
      outcome: "abandoned" as const,
      reason: null,
      at: 1,
      requestId: "r",
      prior: { rootArchived: false, driver: null, tasks: [], autoStart: [] },
    };
    expect(waits([head("1", { closed }), head("2", { waitsOn: ["1"] })])["2"]).toEqual({
      status: "blocked",
      trees: [{ rootId: "1", title: "Tree 1" }],
    });
    expect(
      waits([head("1", { mergeState: "merged" }), head("2", { waitsOn: ["1"] })])["2"],
    ).toBeUndefined();
  });
});

describe("gateOf", () => {
  const gate = {
    requestId: "r1",
    failures: 0,
    toParent: false,
    filesOutsideOwns: [],
    manual: 0,
    at: 1,
  };

  it("has no gate line before a gate ran", () => {
    expect(gateOf({})).toEqual({});
  });

  it("names the first failed command, and none on a pass", () => {
    const failure = { outcome: "fail" as const, exitCode: 1, head: "", logPath: "/l" };
    expect(
      gateOf({
        gate: {
          ...gate,
          result: "fail",
          failed: [
            { ...failure, command: "test" },
            { ...failure, command: "lint" },
          ],
        },
      }),
    ).toEqual({ gate: { result: "fail", failed: "test" } });
    expect(
      gateOf({
        gate: {
          ...gate,
          result: "pass",
          failed: [],
          reused: [{ command: "test", at: 1, logPath: "/l", durationMs: 20 }],
        },
      }),
    ).toEqual({
      gate: {
        result: "pass",
        reused: [{ command: "test", at: 1, logPath: "/l", durationMs: 20 }],
      },
    });
  });
});

describe("chainOf", () => {
  const chain = (index: number) => ({
    chain: { firstId: "2", index, length: 3 },
    mode: "build" as const,
  });

  it("gives each node its step and the first earlier node that is not Done", () => {
    const one = thread("2", { ...chain(0), title: "One", lifecycle: "completed" });
    const two = thread("3", { ...chain(1), title: "Two" });
    const three = thread("4", { ...chain(2), title: "Three" });
    const projection = projectionOf([three, one, two]);
    expect(chainOf(projection, one)).toEqual({ chain: { step: 1, of: 3 } });
    expect(chainOf(projection, two)).toEqual({ chain: { step: 2, of: 3 } });
    expect(chainOf(projection, three)).toEqual({
      chain: { step: 3, of: 3, after: { id: "3", title: "Two" } },
    });
  });

  it("is empty outside a chain, and buildGraph carries it on the node", () => {
    const plain = thread("5", {});
    expect(chainOf(projectionOf([plain]), plain)).toEqual({});
    const one = thread("2", {
      ...chain(0),
      title: "One",
      kind: "head",
      parentId: null,
      rootId: "2",
    });
    const graph = buildGraph(projectionOf([one]), options);
    expect(graph.nodes.get("2")?.chain).toEqual({ step: 1, of: 3 });
  });
});

describe("treeNumbers", () => {
  it("numbers each tree from its HEAD in creation order, and keeps a deleted node's number", () => {
    const threads = [
      thread("12", { createdAt: 30 }),
      thread("9", { createdAt: 20, deletedAt: 40 }),
      // Same millisecond: the smaller id is first, by number, not by string ("100" < "11").
      thread("100", { createdAt: 50 }),
      thread("11", { createdAt: 50 }),
      // The HEAD is 1 even when a row says it was created later.
      thread("1", { kind: "head", parentId: null, createdAt: 99 }),
      thread("7", { rootId: "7", kind: "head", parentId: null, createdAt: 5 }),
      thread("8", { rootId: "7", parentId: "7", createdAt: 6 }),
    ];
    expect(Object.fromEntries(treeNumbers(threads))).toEqual({
      "1": 1,
      "9": 2,
      "12": 3,
      "11": 4,
      "100": 5,
      "7": 1,
      "8": 2,
    });
  });

  it("sends the number on every live node", () => {
    const graph = buildGraph(
      projectionOf([
        thread("1", { kind: "head", parentId: null }),
        thread("2", { createdAt: 1, deletedAt: 2 }),
        thread("3", { createdAt: 3 }),
      ]),
      options,
    );
    expect([...graph.nodes.values()].map((node) => [node.id, node.number])).toEqual([
      ["1", 1],
      ["3", 3],
    ]);
  });
});

describe("waitingOnOf", () => {
  const group = (branchIds: string[], state: ForkGroup["state"] = "open"): ForkGroup => ({
    id: `fg-${branchIds.join("-")}`,
    anchorEntryId: "e1",
    branchIds,
    state,
    createdAt: 0,
  });
  function projectionWith(
    threads: readonly ProjectedThread[],
    groups: Record<string, ForkGroup[]>,
  ): ThreadProjection {
    return { ...projectionOf(threads), forkGroups: (id) => groups[id] ?? [] };
  }
  const head = thread("1", { kind: "head", parentId: null });

  it("names the dependencies that still block, not the Done, dropped or deleted ones", () => {
    const waiting = thread("6", { dependsOn: ["2", "3", "4", "5"] });
    const projection = projectionOf([
      head,
      thread("2", {}),
      thread("3", { lifecycle: "completed" }),
      thread("4", { lifecycle: "dropped" }),
      thread("5", { deletedAt: 1 }),
      waiting,
    ]);
    expect(waitingOnOf(projection, waiting, { kind: "waiting_on_sibling" })).toEqual(["2"]);
  });

  it("names the open group's unsettled branches for a parent's Waiting n/m", () => {
    const projection = projectionWith(
      [head, thread("2", {}), thread("3", { lifecycle: "completed" }), thread("4", {})],
      { "1": [group(["9"], "settled"), group(["2", "3", "4"])] },
    );
    expect(waitingOnOf(projection, head, { kind: "waiting", settled: 1, total: 3 })).toEqual([
      "2",
      "4",
    ]);
  });

  it("names every unsettled descendant of a Done sub-head (tree workflow U1)", () => {
    const sub = thread("2", { lifecycle: "completed" });
    const projection = projectionWith(
      [head, sub, thread("3", { lifecycle: "completed" }), thread("4", {})],
      { "2": [group(["3"], "settled")], "3": [group(["4"])] },
    );
    expect(waitingOnOf(projection, sub, { kind: "waiting", settled: 1, total: 2 })).toEqual(["4"]);
  });

  it("names the node or the parent an ask went to, and nothing for other statuses", () => {
    const child = thread("2", {});
    const projection = projectionOf([head, child]);
    expect(
      waitingOnOf(projection, child, { kind: "waiting_on_node", nodeId: "7", title: "T" }),
    ).toEqual(["7"]);
    expect(waitingOnOf(projection, child, { kind: "waiting_on_parent" })).toEqual(["1"]);
    expect(waitingOnOf(projection, child, { kind: "building" })).toEqual([]);
  });
});
