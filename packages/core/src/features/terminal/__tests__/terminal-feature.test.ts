/** The Terminal over HTTP and the sync registry, wired as `run-server.ts` wires it. */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { ServerMessage } from "@pi-canopy/shared/sync/sync";
import { TerminalTabSchema } from "@pi-canopy/shared/terminal/terminal-tab";
import { afterAll, expect, it, vi } from "vitest";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import {
  disposePiFixtures,
  piContractFixture,
} from "@/features/harness/pi/__tests__/pi-contract-fixture";
import type { PiHarness } from "@/features/harness/pi/pi-harness";
import { capabilityFlags } from "@/features/harness/port/capabilities";
import { createTopicRegistry } from "@/features/sync/topics";
import { createTerminalFeature } from "../feature";

afterAll(disposePiFixtures);
vi.setConfig({ testTimeout: 60_000 });

it("serves a tab's routes and its thread topic, and leaves other threads to their owner", async () => {
  const pi = piContractFixture();
  const harness = pi.harness as PiHarness;
  const topics = createTopicRegistry();
  const terminal = createTerminalFeature({
    access: harness.terminalAccess(),
    projectCwd: (id) => (id === "p1" ? pi.cwd : undefined),
    denyList: () => undefined,
    capabilities: () => capabilityFlags(harness.capabilities),
  });
  const treeThreads: string[] = [];
  terminal.threadTopics(topics).register("thread", {
    subscribe: ({ id }) => {
      treeThreads.push(id);
      return () => {};
    },
  });
  const dir = join(pi.root, "server");
  mkdirSync(dir);
  const server = await bootTestServer({ dir, features: [terminal] });
  const { token } = await pair(server);
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await server.app.request(`${TEST_ORIGIN}/api${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
        origin: TEST_ORIGIN,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json() };
  };

  expect((await call("GET", "/projects/nope/terminal/tabs")).status).toBe(404);
  expect((await call("GET", "/projects/nope/cards")).status).toBe(404);
  expect(await call("GET", "/projects/p1/cards")).toEqual({ status: 200, body: { cards: [] } });
  pi.script([{ steps: [{ kind: "text", text: "over http" }], usage: null }]);
  const created = await call("POST", "/projects/p1/terminal/tabs", { requestId: "c1" });
  expect(created.status).toBe(200);
  const tab = TerminalTabSchema.parse(created.body);

  const messages: ServerMessage[] = [];
  const start = (id: string) =>
    topics.start({ topic: "thread", id }, (message) => messages.push(message));
  const stop = await start(`terminal:${tab.id}`);
  await start("tree-thread");
  expect(treeThreads).toEqual(["tree-thread"]);

  const sent = await call("POST", `/terminal/${tab.id}/send`, { requestId: "m1", text: "hi" });
  expect(sent).toEqual({ status: 200, body: { ok: true } });
  await vi.waitFor(() => expect(JSON.stringify(messages)).toContain("over http"), 20_000);
  expect((await call("GET", `/terminal/${tab.id}/commands`)).status).toBe(200);
  expect((await call("GET", "/projects/p1/terminal/history")).status).toBe(200);
  expect((await call("POST", "/terminal/nope/abort", { requestId: "a1" })).status).toBe(404);

  expect((await call("POST", `/terminal/${tab.id}/close`, { requestId: "x1" })).status).toBe(200);
  expect((await call("GET", "/projects/p1/terminal/tabs")).body).toEqual({ tabs: [] });
  stop?.();
  await server.close();
});
