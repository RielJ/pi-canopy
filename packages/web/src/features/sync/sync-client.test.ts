import { WS_CLOSE, type ClientMessage } from "@pi-canopy/shared";
import { ws } from "msw";
import { setupServer } from "msw/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createSyncClient, type SyncClient } from "./sync-client";
import { assistantEntry, assistantMessage, threadView, userEntry } from "@/mocks/thread-fixtures";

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

function start(onAuthLost = vi.fn<() => void>()) {
  const { server, connections } = startServer();
  const client: SyncClient = createSyncClient({
    url: URL,
    onAuthLost,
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
  it("subscribes on open and resubscribes with `from` after a drop", async () => {
    const { client, connections } = start();
    const { thread } = client.subscribeThread("t1");
    await vi.waitFor(() =>
      expect(connections[0]?.messages).toEqual([
        { type: "subscribe", subscription: { topic: "thread", id: "t1" } },
      ]),
    );

    connections[0]?.send({
      type: "thread.value",
      id: "t1",
      value: threadView({ entries: [userEntry(1, "hi")] }),
    });
    connections[0]?.send({
      type: "thread.ops",
      id: "t1",
      ops: [
        [
          "p",
          ["entries"],
          1,
          0,
          [assistantEntry(4, assistantMessage({ content: [{ type: "text", text: "yo" }] }))],
        ],
      ],
    });
    await vi.waitFor(() => expect(thread.store.getState().items).toHaveLength(2));

    const statuses: string[] = [];
    cleanup.push(client.state.subscribe((state) => statuses.push(state.status)));
    connections[0]?.close(WS_CLOSE.slowConsumer);
    await vi.waitFor(() =>
      expect(connections[1]?.messages).toEqual([
        { type: "subscribe", subscription: { topic: "thread", id: "t1", from: "5" } },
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
