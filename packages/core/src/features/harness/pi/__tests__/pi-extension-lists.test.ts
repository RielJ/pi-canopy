/** Which of the user's extensions a session loads: a head has a host of its own, agents share one. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";
import { writesIn } from "../../port/contract-fixture";
import type { SessionProcess } from "../../port/harness";
import { RequestIdSchema } from "../../port/ids";
import { disposePiFixtures, piContractFixture } from "./pi-contract-fixture";

/** Each test starts real host processes. */
vi.setConfig({ testTimeout: 60_000 });
afterAll(disposePiFixtures, 60_000);

/** Which of the extensions answer their own slash command. An absent one's is a plain message. */
async function loadedIn(process: SessionProcess, names: readonly string[]): Promise<string[]> {
  const { root, harness, cwd } = piContractFixture();
  for (const name of names) {
    const dir = join(root, "agent", "extensions", name);
    mkdirSync(dir);
    writeFileSync(
      join(dir, "index.ts"),
      `export default (pi) => pi.registerCommand("${name}-hi", { handler: async () => {} });\n`,
    );
  }
  const started = await harness.start({
    cwd,
    systemPrompt: "",
    tools: [],
    guard: writesIn(cwd),
    process,
  });
  if (!started.ok) throw new Error(started.error.reason);
  const loaded: string[] = [];
  for (const name of names) {
    const sent = await harness.deliver({
      sessionId: started.value,
      requestId: RequestIdSchema.parse(name),
      parts: [{ type: "text", markdown: `/${name}-hi` }],
      whenBusy: "followUp",
    });
    if (sent.ok && sent.value.kind === "handled") loaded.push(name);
  }
  return loaded;
}

it("a head leaves out only what cannot work in canopy or what canopy replaces", async () => {
  expect(await loadedIn("own", ["peers", "idle", "subagents"])).toEqual(["peers"]);
});

it("an agent also leaves out what breaks when sessions share a host", async () => {
  expect(await loadedIn("shared", ["peers", "idle", "subagents"])).toEqual([]);
});
