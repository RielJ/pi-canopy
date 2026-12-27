import { applyProjectsNeedsYou, projectsQueryKey } from "@/features/projects/queries";
import { MOCK_PROJECTS } from "@/mocks/projects-mock";
import { snapshotMessage, threadView } from "@/mocks/thread-fixtures";
import type { ListProjectsResponse } from "@pi-canopy/shared/projects/project-requests";
import { WS_CLOSE, type ClientMessage } from "@pi-canopy/shared/sync/sync";
import { QueryClient } from "@tanstack/react-query";
import { ws } from "msw";
import { setupServer } from "msw/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSyncClient,
  KEPT_THREADS,
  type SyncClient,
  type SyncClientOptions,
} from "../sync-client";
import { graphEdge, graphNode, graphPatch } from "@/mocks/graph-mock";

const URL = "ws://sync.test/ws";
const link = ws.link(URL);

type Connection = {
  messages: ClientMessage[];
  close(code: number): void;
  send(value: unknown): void;
};

/** An msw socket server that records each connection's client frames. */
function startServer() {
  const connections: Connection[] = [];
  const server = setupServer(
    link.addEventListener("connection", ({ client }) => {
      const connection: Connection = {
        messages: [],
        close: (code) => client.close(code),
        send: (value) => client.send(JSON.stringify(value)),
      };
      connections.push(connection);
      client.addEventListener("message", (event) => {
        if (typeof event.data === "string") connection.messages.push(JSON.parse(event.data));
      });
    }),
  );
  server.listen({ onUnhandledFrame: "error" });
  return { server, connections };
}

let cleanup: (() => void)[] = [];
afterEach(() => {
  for (const each of cleanup.reverse()) each();
  cleanup = [];
});

function start(
  onAuthLost = vi.fn<() => void>(),
  extra: Pick<SyncClientOptions, "onProjectsNeedsYou"> = {},
) {
  const { server, connections } = startServer();
  const client: SyncClient = createSyncClient({
    url: URL,
    onAuthLost,
    ...extra,
    minReconnectDelayMs: 5,
    maxReconnectDelayMs: 10,
  });
  client.connect();
  cleanup.push(
    () => server.close(),
    () => client.close(),
  );
  return { client, connections, onAuthLost };
}

describe("sync client", () => {
  it("subscribes on open and resubscribes with `fromKey` after a drop", async () => {
    const { client, connections } = start();
    const { thread } = client.subscribeThread("t1");
    await vi.waitFor(() =>
      expect(connections[0]?.messages).toEqual([
        { type: "subscribe", subscription: { topic: "thread", id: "t1" } },
      ]),
    );

    const row = (seq: number) => ({
      key: `u${seq}`,
      seq,
      kind: "user",
      at: seq,
      parts: [{ type: "text", markdown: "hi" }],
      forkable: true,
    });
    connections[0]?.send({ type: "thread.rows", id: "t1", upsert: [row(5)], remove: [] });
    connections[0]?.send({ type: "thread.rows", id: "t1", upsert: [row(1)], remove: [] });
    await vi.waitFor(() =>
      expect(thread.store.getState().rows.map((each) => each.key)).toEqual(["u1", "u5"]),
    );

    const statuses: string[] = [];
    cleanup.push(client.state.subscribe((state) => statuses.push(state.status)));
    connections[0]?.close(WS_CLOSE.slowConsumer);
    await vi.waitFor(() =>
      expect(connections[1]?.messages).toEqual([
        { type: "subscribe", subscription: { topic: "thread", id: "t1", fromKey: "u5" } },
      ]),
    );
    expect(statuses).toEqual(["reconnecting", "open"]);
  });

  it("stops and reports lost auth on 4401, without reconnecting", async () => {
    const { client, connections, onAuthLost } = start();
    await vi.waitFor(() => expect(client.state.getState().status).toBe("open"));
    connections[0]?.close(WS_CLOSE.unauthorized);
    await vi.waitFor(() => expect(onAuthLost).toHaveBeenCalledOnce());
    expect(client.state.getState().status).toBe("auth-lost");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(connections).toHaveLength(1);
  });

  it("reports 1009 once and does not reconnect", async () => {
    const { client, connections, onAuthLost } = start();
    await vi.waitFor(() => expect(client.state.getState().status).toBe("open"));
    connections[0]?.close(WS_CLOSE.messageTooBig);
    await vi.waitFor(() => expect(client.state.getState().status).toBe("failed"));
    expect(client.state.getState().error).toMatch(/1009/);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(connections).toHaveLength(1);
    expect(onAuthLost).not.toHaveBeenCalled();
  });

  it("takes the fork groups that a thread.snapshot carries", async () => {
    const { client, connections } = start();
    const { thread } = client.subscribeThread("t1");
    await vi.waitFor(() => expect(connections[0]?.messages).toHaveLength(1));
    const group = {
      id: "g1",
      anchorKey: "a4",
      state: "open" as const,
      settled: 0,
      total: 0,
      branches: [],
    };
    const snapshot = snapshotMessage("t1", threadView({ entries: [] }));
    connections[0]?.send({ ...snapshot, forks: [group] });
    await vi.waitFor(() => expect(thread.store.getState().forks).toEqual([group]));
    connections[0]?.send(snapshot);
    await vi.waitFor(() => expect(thread.store.getState().forks).toEqual([]));
  });

  it("routes thread.forks into the thread store, replacing the list", async () => {
    const { client, connections } = start();
    const { thread } = client.subscribeThread("t1");
    await vi.waitFor(() => expect(connections[0]?.messages).toHaveLength(1));
    const group = {
      id: "g1",
      anchorKey: "a4",
      state: "open",
      settled: 0,
      total: 1,
      branches: [
        {
          id: "f1",
          title: "A",
          kind: "fork",
          status: { kind: "idle" },
          canComplete: false,
          canReopen: false,
          pulled: false,
          waitsOn: [],
        },
      ],
    };
    connections[0]?.send({ type: "thread.forks", id: "t1", groups: [group] });
    await vi.waitFor(() => expect(thread.store.getState().forks).toEqual([group]));
    connections[0]?.send({ type: "thread.forks", id: "t1", groups: [] });
    await vi.waitFor(() => expect(thread.store.getState().forks).toEqual([]));
  });

  it("routes thread.plans into the thread store, replacing the list", async () => {
    const { client, connections } = start();
    const { thread } = client.subscribeThread("t1");
    await vi.waitFor(() => expect(connections[0]?.messages).toHaveLength(1));
    const plan = {
      id: "p1",
      threadId: "t1",
      toolCallId: "call-1",
      createdAt: 1,
      updatedAt: 1,
      state: "pending",
      branches: [{ key: "b1", title: "A", brief: "Do A", mode: "build", dependsOn: [], tags: [] }],
    };
    connections[0]?.send({ type: "thread.plans", id: "t1", plans: [plan] });
    await vi.waitFor(() => expect(thread.store.getState().plans).toEqual([plan]));
    connections[0]?.send({ type: "thread.plans", id: "t1", plans: [] });
    await vi.waitFor(() => expect(thread.store.getState().plans).toEqual([]));
  });

  it("routes next.rows by root into the graph store", async () => {
    const { client, connections } = start();
    const { graph } = client.subscribeGraph("r1");
    const all = client.subscribeGraph(undefined);
    await vi.waitFor(() => expect(connections[0]?.messages).toHaveLength(2));
    const row = {
      group: "ready",
      threadId: "t1",
      shortId: "84a3",
      rootId: "r1",
      title: "A",
      lastActivityAt: 1,
      meta: "",
    };
    connections[0]?.send({ type: "next.rows", rootId: "r1", rows: [row] });
    await vi.waitFor(() => expect(graph.store.getState().nextRows).toEqual([row]));
    expect(all.graph.store.getState().nextRows).toEqual([]);
    connections[0]?.send({ type: "next.rows", rows: [row, { ...row, threadId: "t2" }] });
    await vi.waitFor(() => expect(all.graph.store.getState().nextRows).toHaveLength(2));
  });

  it("routes tree.patch by root and resubscribes the graph after a drop", async () => {
    const { client, connections } = start();
    const { graph } = client.subscribeGraph("r1");
    const all = client.subscribeGraph(undefined);
    await vi.waitFor(() =>
      expect(connections[0]?.messages).toEqual([
        { type: "subscribe", subscription: { topic: "graph", rootId: "r1" } },
        { type: "subscribe", subscription: { topic: "graph" } },
      ]),
    );

    connections[0]?.send(
      graphPatch({
        rootId: "r1",
        reset: true,
        upsertNodes: [graphNode("a"), graphNode("b", { parentId: "a" })],
        upsertEdges: [graphEdge("parent", "a", "b")],
      }),
    );
    await vi.waitFor(() => expect(graph.store.getState().nodes.size).toBe(2));
    expect(all.graph.store.getState().loaded).toBe(false);

    connections[0]?.close(WS_CLOSE.slowConsumer);
    await vi.waitFor(() =>
      expect(connections[1]?.messages).toEqual([
        { type: "subscribe", subscription: { topic: "graph", rootId: "r1" } },
        { type: "subscribe", subscription: { topic: "graph" } },
      ]),
    );
    connections[1]?.send(graphPatch({ rootId: "r1", reset: true, upsertNodes: [graphNode("a")] }));
    await vi.waitFor(() => expect([...graph.store.getState().nodes.keys()]).toEqual(["a"]));

    all.release();
    await vi.waitFor(() =>
      expect(connections[1]?.messages.at(-1)).toEqual({
        type: "unsubscribe",
        subscription: { topic: "graph" },
      }),
    );
  });

  it("subscribes a project's all-roots graph by projectId and routes its rootless frames (FR-P4)", async () => {
    const { client, connections } = start();
    const ship = client.subscribeGraph(undefined, "p-ship");
    expect(client.graph(undefined, "p-ship")).toBe(ship.graph);
    expect(client.graph(undefined, "p-canopy")).not.toBe(ship.graph);
    expect(client.graph("r1", "p-ship")).toBe(client.graph("r1"));
    await vi.waitFor(() =>
      expect(connections[0]?.messages).toEqual([
        { type: "subscribe", subscription: { topic: "graph", projectId: "p-ship" } },
      ]),
    );
    connections[0]?.send(graphPatch({ reset: true, upsertNodes: [graphNode("a")] }));
    await vi.waitFor(() => expect([...ship.graph.store.getState().nodes.keys()]).toEqual(["a"]));
    connections[0]?.send({
      type: "error",
      code: "not_found",
      message: "No such project",
      subscription: { topic: "graph", projectId: "p-ship" },
    });
    await vi.waitFor(() => expect(ship.graph.store.getState().error).toBe("No such project"));

    ship.release();
    await vi.waitFor(() =>
      expect(connections[0]?.messages.at(-1)).toEqual({
        type: "unsubscribe",
        subscription: { topic: "graph", projectId: "p-ship" },
      }),
    );
  });

  it("subscribes the projects topic on open and writes projects.needsYou into the project cache (AC-P4)", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData<ListProjectsResponse>(projectsQueryKey, { projects: MOCK_PROJECTS });
    const { connections } = start(undefined, {
      onProjectsNeedsYou: (projects) => applyProjectsNeedsYou(queryClient, projects),
    });
    await vi.waitFor(() =>
      expect(connections[0]?.messages).toEqual([
        { type: "subscribe", subscription: { topic: "projects" } },
      ]),
    );
    const needsYou = () =>
      queryClient
        .getQueryData<ListProjectsResponse>(projectsQueryKey)
        ?.projects.map((p) => [p.id, p.needsYou]);

    connections[0]?.send({
      type: "projects.needsYou",
      projects: [{ projectId: "p-ship", needsYou: 3 }],
    });
    await vi.waitFor(() =>
      expect(needsYou()).toEqual([
        ["p-canopy", 0],
        ["p-ship", 3],
      ]),
    );
    // A project left out of the frame has 0.
    connections[0]?.send({
      type: "projects.needsYou",
      projects: [{ projectId: "p-canopy", needsYou: 1 }],
    });
    await vi.waitFor(() =>
      expect(needsYou()).toEqual([
        ["p-canopy", 1],
        ["p-ship", 0],
      ]),
    );

    connections[0]?.close(WS_CLOSE.slowConsumer);
    await vi.waitFor(() =>
      expect(connections[1]?.messages).toEqual([
        { type: "subscribe", subscription: { topic: "projects" } },
      ]),
    );
  });

  it("shows a released thread from memory, then takes the snapshot of the new subscribe", async () => {
    const { client, connections } = start();
    const first = client.subscribeThread("t1");
    await vi.waitFor(() => expect(connections[0]?.messages).toHaveLength(1));
    const snapshot = snapshotMessage("t1", threadView({ entries: [] }));
    connections[0]?.send(snapshot);
    await vi.waitFor(() => expect(first.thread.store.getState().loaded).toBe(true));
    first.release();

    const second = client.subscribeThread("t1");
    expect(second.thread.store.getState().loaded).toBe(true);
    await vi.waitFor(() =>
      expect(connections[0]?.messages.map(({ type }) => type)).toEqual([
        "subscribe",
        "unsubscribe",
        "subscribe",
      ]),
    );
    connections[0]?.send({ ...snapshot, header: { ...snapshot.header, title: "Renamed" } });
    await vi.waitFor(() => expect(second.thread.store.getState().header?.title).toBe("Renamed"));
  });

  it("warms a thread once: loads it, lets go of it and keeps it for the visit", async () => {
    const { client, connections } = start();
    await vi.waitFor(() => expect(client.state.getState().status).toBe("open"));
    const warmed = client.warm("t1");
    await vi.waitFor(() => expect(connections[0]?.messages).toHaveLength(1));
    connections[0]?.send(snapshotMessage("t1", threadView({ entries: [] })));
    await warmed;
    await client.warm("t1");
    expect(client.thread("t1").store.getState().loaded).toBe(true);
    await vi.waitFor(() =>
      expect(connections[0]?.messages.map(({ type }) => type)).toEqual([
        "subscribe",
        "unsubscribe",
      ]),
    );
  });

  it("forgets the oldest released threads past the limit, and never a subscribed one", () => {
    const { client } = start();
    const visit = (id: string) => {
      const subscription = client.subscribeThread(id);
      subscription.thread.applySnapshot(snapshotMessage(id, threadView({ entries: [] })));
      return subscription;
    };
    const open = visit("open");
    const visits = Array.from({ length: KEPT_THREADS + 1 }, (_, n) => visit(`t${n}`));
    for (const { release } of visits) release();
    expect(client.thread("open")).toBe(open.thread);
    expect(client.thread("t1")).toBe(visits[1]?.thread);
    expect(client.thread("t0")).not.toBe(visits[0]?.thread);
  });

  it("unsubscribes when the last reference is released", async () => {
    const { client, connections } = start();
    const first = client.subscribeThread("t1");
    const second = client.subscribeThread("t1");
    expect(second.thread).toBe(first.thread);
    await vi.waitFor(() => expect(connections[0]?.messages).toHaveLength(1));
    first.release();
    second.release();
    await vi.waitFor(() =>
      expect(connections[0]?.messages.at(-1)).toEqual({
        type: "unsubscribe",
        subscription: { topic: "thread", id: "t1" },
      }),
    );
  });
});
