/**
 * W12 `thread.plans` on the `thread` topic (`ThreadPlansMessageSchema`): sent after the first
 * `thread.value`, then on every plan change. A real listening server and `ws` as the client.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ServerMessage } from "@pi-canopy/shared/sync/messages";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  bootSyncServer,
  createRoot,
  open,
  type SyncServer,
  type TestClient,
} from "@/features/sync/testing/sync-server";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";

let dir: string;
const servers: SyncServer[] = [];
const clients: TestClient[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-plans-sync-"));
});

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  for (const booted of servers.splice(0)) await booted.server.close();
  await rm(dir, { recursive: true, force: true });
});

type PlansMessage = Extract<ServerMessage, { type: "thread.plans" }>;

function plansOf(id: string, match: (message: PlansMessage) => boolean = () => true) {
  return (message: ServerMessage): message is PlansMessage =>
    message.type === "thread.plans" && message.id === id && match(message);
}

describe("thread.plans", () => {
  it("sends the list on subscribe, then on create and discard, and skips unchanged lists", async () => {
    const booted = await bootSyncServer({ dir, provider: createScriptedProvider().provider });
    servers.push(booted);
    const rootId = await createRoot(booted);
    const ws = await open({ port: booted.port, cookie: booted.cookie });
    clients.push(ws);
    ws.send({ type: "subscribe", subscription: { topic: "thread", id: rootId } });

    const first = await ws.next(plansOf(rootId));
    expect(first.plans).toEqual([]);
    const types = ws.frames.map((frame) => frame.message.type);
    expect(types.indexOf("thread.value")).toBeLessThan(types.indexOf("thread.plans"));

    const store = booted.threads.plans();
    const plan = await store.create({
      id: "plan-1",
      threadId: rootId,
      toolCallId: "call-1",
      taskId: "task-1",
      branches: [
        { key: "b1", title: "B1", brief: "Do it", mode: "build", dependsOn: [], tags: [] },
      ],
      createdAt: 1,
      updatedAt: 1,
      state: "pending",
    });
    const created = await ws.next(plansOf(rootId, (m) => m.plans.length === 1));
    expect(created.plans[0]).toMatchObject({
      id: "plan-1",
      state: "pending",
      toolCallId: "call-1",
    });

    await store.exclusive(() => store.put({ ...plan, state: "discarded", updatedAt: 2 }));
    await ws.next(plansOf(rootId, (m) => m.plans[0]?.state === "discarded"));

    // A write that changes nothing in the view sends nothing.
    const mark = ws.frames.length;
    await store.exclusive(() => store.put({ ...plan, state: "discarded", updatedAt: 2 }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ws.frames.slice(mark).filter((frame) => plansOf(rootId)(frame.message))).toHaveLength(0);
  });
});
