import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectProtocol } from "@pi-canopy/host/protocol/connection";
import { HostToServer, ServerToHost } from "@pi-canopy/host/protocol/messages";
import { afterEach, describe, expect, it } from "vitest";
import { BackgroundRuns } from "../background/background-runs";
import { SessionRouter } from "./session-router";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

async function setup() {
  const root = mkdtempSync(join(tmpdir(), "router-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const server = createServer();
  cleanups.push(() => server.close());
  const path = join(root, "h.sock");
  const accepted = new Promise<Socket>((resolve) => server.once("connection", resolve));
  await new Promise<void>((resolve) => server.listen(path, resolve));
  const serverSocket = createConnection(path);
  await new Promise<void>((resolve) => serverSocket.once("connect", () => resolve()));
  const host = connectProtocol(await accepted, { outgoing: HostToServer, incoming: ServerToHost });
  const toHost = connectProtocol(serverSocket, { outgoing: ServerToHost, incoming: HostToServer });
  cleanups.push(
    () => host.dispose(),
    () => toHost.dispose(),
  );
  const background = new BackgroundRuns({ dataDir: join(root, "data"), log: { warn: () => {} } });
  const router = new SessionRouter({ log: { warn: () => {} }, background });
  router.bind(toHost);
  return { root, host, router, background };
}

function writeRun(dir: string): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "run.json"),
    JSON.stringify({
      id: "plan-1",
      kind: "plan",
      task: "t",
      createdAt: "2026-12-16T00:00:00.000Z",
      members: [
        {
          key: "A",
          label: "Plan A",
          model: "m",
          sessionFile: join(dir, "A.session.jsonl"),
          status: "running",
        },
      ],
    }),
  );
}

describe("SessionRouter background runs", () => {
  it("records a session's pi children even when no handler owns the session", async () => {
    const { root, host, background } = await setup();
    const runDir = join(root, "data", "multi-runs", "plan-1");
    writeRun(runDir);

    host.notify("session.children", {
      sessionKey: "pt_unowned",
      children: [{ pid: 77, sessionFile: join(runDir, "A.session.jsonl") }],
    });
    await expect.poll(() => background.liveCount("pt_unowned")).toBe(1);

    const [entry] = await background.list("pt_unowned");
    expect([entry?.runId, entry?.run.members[0]?.status]).toEqual(["plan-1", "running"]);
  });

  it("takes a replay's children for an owner reattaching after a restart", async () => {
    const { router, background } = await setup();

    router.children("pt_node", [{ pid: 5 }]);
    router.children("pt_old_host", undefined);

    expect([background.liveCount("pt_node"), background.liveCount("pt_old_host")]).toEqual([1, 0]);
  });
});
