import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { ListModelsResponseSchema } from "@pi-canopy/shared";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "./create-server";
import type { ServerFeature } from "./feature";
import { bootTestServer, pair, TEST_ORIGIN, writeJson } from "./testing";

let dir: string;
const open: CanopyServer[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-server-"));
});

afterEach(async () => {
  for (const server of open.splice(0)) await server.close();
  await rm(dir, { recursive: true, force: true });
});

async function boot(input: Omit<Parameters<typeof bootTestServer>[0], "dir"> = {}) {
  const server = await bootTestServer({ dir, ...input });
  open.push(server);
  return server;
}

function tcpHandles(): number {
  return process
    .getActiveResourcesInfo()
    .filter((name) => name === "TCPServerWrap" || name === "TCPSocketWrap").length;
}

describe("boot and shutdown", () => {
  it("listens, serves, closes with no TCP handles left, and reopens the same data dir", async () => {
    const before = tcpHandles();
    const first = await boot({ port: 0 });
    const { port } = await first.listen();
    const res = await fetch(`http://127.0.0.1:${port}/healthz`);
    expect(res.status).toBe(200);
    // A keep-alive connection is still open here; close() must end it.
    await first.close();
    await first.close();
    // fetch's pooled client socket sees the server's FIN a few ticks later.
    await expect.poll(tcpHandles, { timeout: 2000, interval: 20 }).toBe(before);

    const second = await boot({ port: 0 });
    expect(second.owner).toBe(first.owner);
  });

  it("refuses two features that both provide the harness env", async () => {
    const withEnv = (name: string): ServerFeature => ({
      name,
      harness: () => ({ env: () => undefined }),
    });
    await expect(boot({ features: [withEnv("a"), withEnv("b")] })).rejects.toThrow(
      "more than one feature provides the harness env: a, b",
    );
  });
});

describe("GET /api/models", () => {
  it("lists models of providers with credentials in auth.json only", async () => {
    const [first] = getBuiltinModels("anthropic");
    if (first === undefined) throw new Error("pi-ai has no anthropic models");
    await writeJson(join(dir, "pi-agent", "auth.json"), {
      anthropic: { type: "api_key", key: "sk-test-not-real" },
    });
    await writeJson(join(dir, "pi-agent", "settings.json"), {
      defaultProvider: "anthropic",
      defaultModel: first.id,
    });
    const server = await boot();
    const { token } = await pair(server);

    const res = await server.app.request(`${TEST_ORIGIN}/api/models`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = ListModelsResponseSchema.parse(await res.json());
    expect(body.models.length).toBe(getBuiltinModels("anthropic").length);
    expect(new Set(body.models.map((model) => model.provider))).toEqual(new Set(["anthropic"]));
    expect(body.defaultModel).toEqual({ provider: "anthropic", id: first.id });
  });

  it("is empty with no credentials, and the default model is null", async () => {
    await writeJson(join(dir, "pi-agent", "settings.json"), {
      defaultProvider: "anthropic",
      defaultModel: "claude-opus-5-5",
    });
    const server = await boot();
    const { token } = await pair(server);
    const res = await server.app.request(`${TEST_ORIGIN}/api/models`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(ListModelsResponseSchema.parse(await res.json())).toEqual({
      models: [],
      defaultModel: null,
    });
  });
});
