/** The model list on a real pi host: what the user's extensions add, and what happens without one. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Switches } from "@pi-canopy/shared/settings/project-settings";
import { afterEach, expect, it } from "vitest";
import { writesIn } from "../../port/contract-fixture";
import { PiHarness } from "../pi-harness";

const SCRIPTED_EXTENSION = fileURLToPath(
  import.meta.resolve("@pi-canopy/host/testing/scripted-extension"),
);
/** Each test starts real host processes. */
const HOST_TIMEOUT = 60_000;
const silent = { info: () => {}, warn: () => {}, error: () => {} };

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** An agent dir under a short root (host socket paths stay under 104 bytes). */
function fixture(env: NodeJS.ProcessEnv = {}) {
  const root = mkdtempSync(join(tmpdir(), "pm-"));
  const agentDir = join(root, "agent");
  const cwd = join(root, "repo");
  const dataDir = join(root, "data");
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  mkdirSync(cwd);
  const switches: { extensions: Switches } = { extensions: {} };
  const harness = new PiHarness({
    dataDir,
    logsDir: join(root, "logs"),
    log: silent,
    agentDir,
    switches: () => ({ extensions: switches.extensions, skills: {} }),
    env: {
      PATH: process.env["PATH"],
      HOME: process.env["HOME"],
      PI_CODING_AGENT_DIR: agentDir,
      PI_OFFLINE: "1",
      ...env,
    },
    resolveRelease: () => ({
      source: "bundled",
      version: "1.10.0",
      reason: "no-install",
      note: "",
    }),
  });
  cleanups.push(async () => {
    await harness.shutdown();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    cwd,
    dataDir,
    harness,
    switches,
    extension: (name: string, text: string) =>
      writeFileSync(join(agentDir, "extensions", `${name}.ts`), text),
    async providers(): Promise<string[]> {
      const listed = await harness.models();
      if (!listed.ok) throw new Error(listed.error.reason);
      return [...new Set(listed.value.models.map(({ provider }) => provider))].toSorted();
    },
  };
}

const SCRIPTED = `export { default } from ${JSON.stringify(SCRIPTED_EXTENSION)};\n`;

/** An extension that registers the provider `acme` with its own key. */
const ACME = `export default function (pi) {
  pi.registerProvider("acme", {
    baseUrl: "http://127.0.0.1:1/v1",
    apiKey: "test",
    api: "openai-completions",
    models: [{
      id: "m1", name: "Model One", reasoning: false, input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 1000, maxTokens: 100,
    }],
  });
}
`;

it(
  "lists an extension's model, and a session switches to it",
  async () => {
    const { cwd, harness, extension } = fixture();
    extension("scripted", SCRIPTED);
    extension("acme", ACME);

    const listed = await harness.models();
    if (!listed.ok) throw new Error(listed.error.reason);
    expect(listed.value.models).toContainEqual({
      provider: "acme",
      id: "m1",
      name: "Model One",
      shortName: "m1",
      thinkingLevels: [],
    });

    const session = await harness.start({
      cwd,
      systemPrompt: "Be brief.",
      tools: [],
      guard: writesIn(cwd),
      model: { provider: "scripted", id: "s1" },
      process: "shared",
    });
    if (!session.ok) throw new Error(session.error.reason);
    const { setModel } = harness.capabilities;
    if (!setModel.on) throw new Error("no setModel");
    expect(
      await setModel.setModel({
        sessionId: session.value,
        model: { provider: "acme", id: "m1" },
      }),
    ).toMatchObject({ ok: true });
  },
  HOST_TIMEOUT,
);

it(
  "follows a new extension and a switch without a restart",
  async () => {
    const { extension, providers, switches } = fixture();
    extension("scripted", SCRIPTED);
    expect(await providers()).toEqual(["scripted"]);

    extension("acme", ACME);
    expect(await providers()).toEqual(["acme", "scripted"]);

    switches.extensions = { "global:acme": false };
    expect(await providers()).toEqual(["scripted"]);
  },
  HOST_TIMEOUT,
);

it(
  "is logged out with an extension that adds no provider, and available with one that does",
  async () => {
    const { extension, harness } = fixture();
    extension("plain", "export default () => {};\n");
    expect(await harness.health()).toMatchObject({
      kind: "unavailable",
      reason: expect.stringContaining("logged out"),
      fixHint: expect.stringContaining("/login"),
    });

    extension("acme", ACME);
    expect(await harness.health()).toEqual({ kind: "available" });
  },
  HOST_TIMEOUT,
);

it(
  "lists a project extension's models for its folder only, and counts its login",
  async () => {
    const { cwd, harness } = fixture();
    mkdirSync(join(cwd, ".pi", "extensions"), { recursive: true });
    writeFileSync(join(cwd, ".pi", "extensions", "acme.ts"), ACME);
    expect(await harness.health()).toMatchObject({ kind: "unavailable" });

    const idsOf = async (args?: { folder: string }) => {
      const listed = await harness.models(args);
      if (!listed.ok) throw new Error(listed.error.reason);
      return listed.value.models.map(({ provider, id }) => `${provider}/${id}`);
    };
    expect(await idsOf({ folder: cwd })).toEqual(["acme/m1"]);
    expect(await idsOf()).toEqual([]);
    expect(await harness.health()).toEqual({ kind: "available" });
  },
  HOST_TIMEOUT,
);

it("lists pi's own models when no host starts", async () => {
  const { dataDir, extension, providers } = fixture({ ANTHROPIC_API_KEY: "test" });
  extension("acme", ACME);
  // The host's records and socket go under it.
  writeFileSync(dataDir, "not a folder");
  expect(await providers()).toEqual(["anthropic"]);
});
