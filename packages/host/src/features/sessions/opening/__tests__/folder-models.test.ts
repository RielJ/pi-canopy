import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { createTestHost, type TestHost } from "@/features/testing/test-host";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A host whose agent dir has one extension per name; each registers a provider of that name. */
async function hostWith(names: readonly string[]) {
  const root = mkdtempSync(join(tmpdir(), "canopy-folder-models-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const agentDir = join(root, "agent");
  const log = join(root, "log.txt");
  mkdirSync(join(agentDir, "extensions"), { recursive: true });
  for (const name of names) {
    writeFileSync(
      join(agentDir, "extensions", `${name}.ts`),
      `import { appendFileSync } from "node:fs";
const note = (what) => appendFileSync(${JSON.stringify(log)}, ${JSON.stringify(`${name} `)} + what + "\\n");
export default function (pi) {
  const timer = setInterval(() => note("tick"), 10);
  note("load");
  pi.registerProvider(${JSON.stringify(name)}, {
    baseUrl: "http://127.0.0.1:1/v1",
    apiKey: "test",
    api: "openai-completions",
    models: [{
      id: "m1", name: "Model One", reasoning: false, input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 1000, maxTokens: 100,
    }],
  });
  pi.on("session_shutdown", () => { clearInterval(timer); note("shutdown"); });
}
`,
    );
  }
  const host = await createTestHost({ agentDir });
  cleanups.push(() => host.dispose());
  const lines = () =>
    existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
  return { host, agentDir, lines };
}

const listedBy = async (host: TestHost, cwd: string, denied: readonly string[] = []) => {
  const { models } = await host.registry.modelsForFolder({
    cwd,
    deny: denied.map((name) => ({ name: `${name}.ts`, reason: "off" })),
  });
  return models.filter(({ provider }) => ["acme", "other"].includes(provider));
};

it("lists the models an extension adds, and leaves no session, file or timer", async () => {
  const { host, agentDir, lines } = await hostWith(["acme"]);
  const cwd = host.tempDir("cwd");

  expect(await listedBy(host, cwd)).toEqual([
    {
      provider: "acme",
      modelId: "m1",
      name: "Model One",
      reasoning: false,
      contextWindow: 1000,
      thinkingLevels: ["off"],
    },
  ]);

  expect(host.registry.size).toBe(0);
  expect(host.events).toEqual([]);
  expect(readdirSync(cwd)).toEqual([]);
  expect(existsSync(join(agentDir, "sessions"))).toBe(false);
  const after = lines();
  expect(after.at(-1)).toBe("acme shutdown");
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(lines()).toEqual(after);
});

it("leaves out a denied extension, also after an earlier list had it", async () => {
  const { host, lines } = await hostWith(["acme", "other"]);
  const cwd = host.tempDir("cwd");
  expect((await listedBy(host, cwd)).map(({ provider }) => provider).toSorted()).toEqual([
    "acme",
    "other",
  ]);
  const loads = () => lines().filter((line) => line === "other load").length;
  const before = loads();

  expect((await listedBy(host, cwd, ["other"])).map(({ provider }) => provider)).toEqual(["acme"]);
  expect(loads()).toBe(before);
});
