/**
 * Settings reach pi: the small model a one-shot uses, and the deny list a new session opens with.
 * The routes run on a real server, the sessions on real pi hosts with a scripted model.
 */
import { existsSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AssistantMessage, Model, Models } from "@earendil-works/pi-ai";
import { ListHarnessesResponseSchema } from "@pi-canopy/shared/settings/harness-settings";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import { createHarnessSettingsFeature } from "@/features/harness/settings/feature";
import { createSettingsFeature } from "@/features/settings/feature";
import { removeDir, tempDir } from "@/lib/git/testing/temp-repo";
import { PiHarness } from "../../pi-harness";

const SCRIPTED_EXTENSION = fileURLToPath(
  import.meta.resolve("@pi-canopy/host/testing/scripted-extension"),
);
const HOST_TIMEOUT = 60_000;
const silent = { info: () => {}, warn: () => {}, error: () => {} };

const SMALL: Model<"anthropic-messages"> = {
  id: "claude-small",
  name: "Small",
  api: "anthropic-messages",
  provider: "anthropic",
  baseUrl: "http://localhost",
  reasoning: false,
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 1000,
  maxTokens: 100,
};

const replyFrom = (model: string): AssistantMessage => ({
  role: "assistant",
  content: [{ type: "text", text: `from ${model}` }],
  api: "anthropic-messages",
  provider: "anthropic",
  model,
  usage: {
    input: 1,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 2,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: "stop",
  timestamp: 1,
});

const models: Pick<Models, "getAvailable" | "getModel" | "completeSimple"> = {
  getAvailable: async () => [SMALL],
  getModel: (provider, id) => (provider === SMALL.provider && id === SMALL.id ? SMALL : undefined),
  completeSimple: async (model) => replyFrom(model.id),
};

let dir: string;
let marker: string;
let pi: PiHarness;
let server: CanopyServer;
let token: string;

async function put(path: string, body: object) {
  const res = await server.app.request(`${TEST_ORIGIN}/api${path}`, {
    method: "PUT",
    headers: {
      authorization: `Bearer ${token}`,
      origin: TEST_ORIGIN,
      "content-type": "application/json",
    },
    body: JSON.stringify({ requestId: "put", ...body }),
  });
  expect(res.status).toBe(200);
  const [entry] = ListHarnessesResponseSchema.parse(await res.json()).harnesses;
  if (entry?.state !== "ready") throw new Error(`pi is ${entry?.state ?? "not listed"}`);
  return entry.settings;
}

beforeEach(async () => {
  dir = await tempDir("ps-");
  marker = join(dir, "marker-loaded");
  const agentDir = join(dir, "agent");
  await mkdir(join(agentDir, "extensions"), { recursive: true });
  await writeFile(
    join(agentDir, "extensions", "scripted.ts"),
    `export { default } from ${JSON.stringify(SCRIPTED_EXTENSION)};\n`,
  );
  await writeFile(
    join(agentDir, "extensions", "marker.ts"),
    `import { writeFileSync } from "node:fs";
export default () => writeFileSync(${JSON.stringify(marker)}, "");
`,
  );
  await writeFile(
    join(agentDir, "settings.json"),
    JSON.stringify({ defaultProvider: "scripted", defaultModel: "s1" }),
  );
  const settings = createSettingsFeature({ defaultHarness: "pi", piCheckBin: () => undefined });
  pi = new PiHarness({
    dataDir: join(dir, "pi"),
    logsDir: join(dir, "logs"),
    log: silent,
    agentDir,
    env: {
      PATH: process.env["PATH"],
      HOME: process.env["HOME"],
      PI_CODING_AGENT_DIR: agentDir,
      PI_OFFLINE: "1",
    },
    resolveRelease: () => ({
      source: "bundled",
      version: "1.10.0",
      reason: "no-install",
      note: "",
    }),
    models,
    smallModel: () => settings.settings().harnessSettings("pi").smallModel,
    denyLists: () => settings.settings().harnessSettings("pi").denyLists,
  });
  const registry = createHarnessRegistry([{ harness: pi }]);
  server = await bootTestServer({
    dir,
    features: [settings, createHarnessSettingsFeature({ settings, registry })],
  });
  ({ token } = await pair(server));
});

afterEach(async () => {
  await server.close();
  await pi.shutdown();
  await removeDir(dir);
});

it(
  "a one-shot uses the small model saved in Settings",
  async () => {
    const ask = () =>
      pi.oneShot({ system: "Name it.", input: "x", signal: new AbortController().signal });
    expect(await ask()).toEqual({ ok: false, error: { reason: "no_small_model" } });
    const smallModel = { provider: SMALL.provider, id: SMALL.id };
    expect((await put("/harnesses/pi/small-model", { smallModel })).smallModel).toEqual(smallModel);
    expect(await ask()).toEqual({ ok: true, value: "from claude-small" });
  },
  HOST_TIMEOUT,
);

it(
  "a session opened after the deny list changes leaves out its extensions",
  async () => {
    const start = async () => {
      rmSync(marker, { force: true });
      const started = await pi.start({
        cwd: dir,
        systemPrompt: "Be brief.",
        tools: [],
        guard: { folder: dir, writes: true },
        process: "shared",
      });
      if (!started.ok) throw new Error(started.error.reason);
      return existsSync(marker);
    };
    expect(await start()).toBe(true);
    const entries = [{ extension: "marker.ts", reason: "test", origin: "user" }];
    const { panel } = await put("/harnesses/pi/deny-list", { hostClass: "tree", entries });
    expect(panel.denyLists.tree).toEqual(entries);
    expect(panel.denyLists.interactive).toEqual(panel.defaultDenyLists.interactive);
    expect(panel.defaultDenyLists.tree.length).toBeGreaterThan(1);
    expect(await start()).toBe(false);
  },
  HOST_TIMEOUT,
);
