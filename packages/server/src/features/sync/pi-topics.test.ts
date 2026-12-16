/**
 * Pi trees on the sync topics (S28): the graph topic carries their rows next to Durable threads and
 * follows row changes, and a `thread` topic with a `pt_` id streams the node's view.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerMessage } from "@pi-canopy/shared/sync/messages";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { TreeRows } from "@/features/pi-trees/tree-rows";
import { buildPiGraph, piProjectOf } from "@/features/pi-trees/views/pi-projection";
import { PiNodeViews } from "@/features/pi-trees/views/pi-thread-view";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import { bootSyncServer, open, type SyncServer, type TestClient } from "./testing/sync-server";

let dir: string;
let store: Store;
let rows: TreeRows;
let booted: SyncServer | undefined;
let ws: TestClient | undefined;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-sync-pi-"));
  store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  rows = new TreeRows(store, { legacyMaxTreeId: () => 0, now: () => 1 });
});

afterEach(async () => {
  await ws?.close();
  await booted?.server.close();
  store.close();
  await rm(dir, { recursive: true, force: true });
});

async function boot(): Promise<TestClient> {
  const views = new PiNodeViews({ rows, nodes: { openNow: () => undefined } });
  booted = await bootSyncServer({
    dir,
    provider: createScriptedProvider().provider,
    sync: {
      piTrees: {
        views: () => views,
        graph: () => buildPiGraph(rows),
        projectOf: (rootId) => piProjectOf(rows, rootId),
        subscribe: (listener) =>
          store.subscribe((changes) => {
            if (changes.some((change) => change.table === "nodes")) listener();
          }),
      },
    },
  });
  ws = await open({ port: booted.port, cookie: booted.cookie });
  return ws;
}

type GraphPatch = Extract<ServerMessage, { type: "graph.patch" }>;

function patchWith(match: (patch: GraphPatch) => boolean) {
  return (message: ServerMessage): message is GraphPatch =>
    message.type === "graph.patch" && match(message);
}

function newTree() {
  return rows.createTree({
    projectId: "p1",
    engine: "pi",
    title: "Faster search",
    root: { role: "feature_head", title: "Faster search", cwd: dir },
  });
}

describe("pi trees on sync", () => {
  it("puts pi nodes on the graph and patches it when a node is added", async () => {
    const { tree, root } = newTree();
    const client = await boot();
    client.send({ type: "subscribe", subscription: { topic: "graph" } });
    const reset = await client.next(patchWith((p) => p.reset));
    expect(reset.upsertNodes).toMatchObject([{ id: root.id, kind: "head", rootId: root.id }]);

    const [child] = rows.addNodes(tree.id, [
      { parentId: root.id, role: "feature_build", title: "Index" },
    ]);
    const added = await client.next(
      patchWith((p) => p.upsertNodes.some((node) => node.id === child?.id)),
    );
    expect(added.upsertEdges).toMatchObject([{ source: root.id, target: child?.id }]);
  });

  it("scopes the graph to a pi tree's project", async () => {
    const { root } = newTree();
    const client = await boot();
    client.send({ type: "subscribe", subscription: { topic: "graph", projectId: "p1" } });
    const inProject = await client.next(patchWith((p) => p.reset));
    expect(inProject.upsertNodes.map((node) => node.id)).toEqual([root.id]);
    client.send({ type: "subscribe", subscription: { topic: "graph", projectId: "p2" } });
    const start = client.frames.length;
    const other = await client.next(
      patchWith((p) => p.reset),
      { start },
    );
    expect(other.upsertNodes).toEqual([]);
  });

  it("streams a pi node's view on its thread topic and reports an unknown node", async () => {
    const { root } = newTree();
    const client = await boot();
    client.send({ type: "subscribe", subscription: { topic: "thread", id: root.id } });
    const value = await client.next(
      (m): m is Extract<ServerMessage, { type: "thread.value" }> => m.type === "thread.value",
    );
    expect(value).toMatchObject({ id: root.id, value: { entries: [] } });

    const missing = "pt_00000000-0000-4000-8000-000000000000";
    client.send({ type: "subscribe", subscription: { topic: "thread", id: missing } });
    const error = await client.next(
      (m): m is Extract<ServerMessage, { type: "error" }> => m.type === "error",
    );
    expect(error).toMatchObject({ code: "not_found", message: `no pi node ${missing}` });
  });
});
