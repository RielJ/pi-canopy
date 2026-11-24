/**
 * `next.rows` on the graph topic against a fake Next source, for the timing the real one cannot
 * stage: a rows change while a subscribe is still reading its first rows.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NextRow } from "@pi-canopy/shared/api/views";
import type { ServerMessage } from "@pi-canopy/shared/sync/messages";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { NextSource } from "@/features/next/feature";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import { bootSyncServer, open, type SyncServer, type TestClient } from "./testing/sync-server";

let dir: string;
const servers: SyncServer[] = [];
const clients: TestClient[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-next-sync-"));
});

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
  for (const booted of servers.splice(0)) await booted.server.close();
  await rm(dir, { recursive: true, force: true });
});

function row(title: string): NextRow {
  return {
    group: "ready",
    threadId: "1",
    shortId: "1",
    rootId: "1",
    title,
    lastActivityAt: 0,
    meta: "",
  };
}

type NextRowsMessage = Extract<ServerMessage, { type: "next.rows" }>;

function isNextRows(message: ServerMessage): message is NextRowsMessage {
  return message.type === "next.rows";
}

/** A source whose first `rows()` call waits for `releaseFirst`; later calls answer at once. */
function gatedSource() {
  let current = [row("old")];
  const listeners = new Set<() => void>();
  let releaseFirst: () => void = () => undefined;
  const firstGate = new Promise<void>((resolve) => {
    releaseFirst = resolve;
  });
  let calls = 0;
  let firstStarted: () => void = () => undefined;
  const started = new Promise<void>((resolve) => {
    firstStarted = resolve;
  });
  const source: NextSource = {
    async rows() {
      calls += 1;
      if (calls === 1) {
        const snapshot = current;
        firstStarted();
        await firstGate;
        return snapshot;
      }
      return current;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return {
    source,
    started,
    releaseFirst: () => releaseFirst(),
    change(title: string) {
      current = [row(title)];
      for (const listener of listeners) listener();
    },
  };
}

describe("next.rows on the graph topic", () => {
  it("re-reads rows that changed while the subscribe was reading them", async () => {
    const gated = gatedSource();
    const booted = await bootSyncServer({
      dir,
      provider: createScriptedProvider().provider,
      sync: { next: { source: () => gated.source } },
    });
    servers.push(booted);
    const ws = await open({ port: booted.port, cookie: booted.cookie });
    clients.push(ws);

    ws.send({ type: "subscribe", subscription: { topic: "graph" } });
    await gated.started;
    gated.change("new");
    // Let the server's change flush run (same process) before the first read returns.
    await new Promise((resolve) => setTimeout(resolve, 20));
    gated.releaseFirst();

    const first = await ws.next(isNextRows);
    expect(first.rows.map((r) => r.title)).toEqual(["old"]);
    const start = ws.frames.findIndex((frame) => frame.message.type === "next.rows") + 1;
    const second = await ws.next(isNextRows, { start });
    expect(second.rows.map((r) => r.title)).toEqual(["new"]);
  });
});
