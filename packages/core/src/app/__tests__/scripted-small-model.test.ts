import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { loadPiModels } from "@/features/harness/pi/models/pi-models";
import { runOneShot } from "@/features/harness/pi/models/one-shot";
import { parseSplitDrafts, SPLIT_SYSTEM_PROMPT } from "@/features/trees/forks/split-drafts";
import { SCRIPTED_SMALL_MODEL, startScriptedSmallModel } from "../scripted-small-model";

let agentDir: string;
let stop: () => void;
beforeEach(async () => {
  agentDir = mkdtempSync(join(tmpdir(), "scripted-small-"));
  stop = await startScriptedSmallModel(agentDir);
});
afterEach(() => {
  stop();
  rmSync(agentDir, { recursive: true, force: true });
});

const ask = async (system: string) =>
  runOneShot({
    models: await loadPiModels({ agentDir, env: {} }),
    model: SCRIPTED_SMALL_MODEL,
    request: { system, input: "hi", signal: AbortSignal.timeout(10_000) },
  });

it("answers Split with AI with two drafts, the second waiting for the first", async () => {
  const reply = await ask(SPLIT_SYSTEM_PROMPT);
  expect(reply.ok && parseSplitDrafts(reply.value)).toMatchObject([
    { title: "Faux part 1", dependsOn: [] },
    { title: "Faux part 2", dependsOn: [0] },
  ]);
});

it("fails every other call, so canopy's fallback shows", async () => {
  expect(await ask("Name this thread.")).toMatchObject({ ok: false, error: { reason: "failed" } });
});
