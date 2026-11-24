/**
 * AC-9 sync timing budget (spec §10), run by `just bench` only: tab B sees each of tab A's sends
 * within {@link AC9_BOUND_MS} ms on localhost. The scenario and its delivery checks are in
 * `ac-9-sync-scenario.ts`; `ac-9-sync.test.ts` runs them in the normal suite.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import { type AcceptanceServer, bootAcceptanceServer } from "./acceptance-server";
import { AC9_BOUND_MS, AC9_SENDS, percentile, runAc9Scenario } from "./ac-9-sync-scenario";

let dir: string;
let booted: AcceptanceServer;
const provider = createScriptedProvider();

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-acc-sync-bench-"));
  booted = await bootAcceptanceServer({ dir, provider: provider.provider });
});

afterAll(async () => {
  await booted.server.close();
  await rm(dir, { recursive: true, force: true });
});

describe("AC-9 budget: a send from tab A streams into tab B", () => {
  it(`delivers each of ${AC9_SENDS} sends to tab B within ${AC9_BOUND_MS} ms`, async () => {
    const { messageLags: message, answerLags: reply } = await runAc9Scenario({
      booted,
      provider,
      dir,
    });
    const summary = {
      sends: AC9_SENDS,
      messageP50Ms: Number(percentile(message, 50).toFixed(1)),
      messageMaxMs: Number((message.at(-1) ?? NaN).toFixed(1)),
      answerP50Ms: Number(percentile(reply, 50).toFixed(1)),
      answerMaxMs: Number((reply.at(-1) ?? NaN).toFixed(1)),
    };
    process.stdout.write(`AC-9 timings ${JSON.stringify(summary)}\n`);
    expect(message).toHaveLength(AC9_SENDS);
    expect(summary.messageMaxMs).toBeLessThan(AC9_BOUND_MS);
  }, 60_000);
});
