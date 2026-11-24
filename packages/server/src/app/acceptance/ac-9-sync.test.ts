/**
 * AC-9 sync (spec §10), correctness half: every send from tab A reaches tab B and tab A over real
 * sockets. The 250 ms bound is a timing budget and runs in `ac-9-sync.bench.test.ts` (`just bench`).
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import { type AcceptanceServer, bootAcceptanceServer } from "./acceptance-server";
import { AC9_SENDS, runAc9Scenario } from "./ac-9-sync-scenario";

let dir: string;
let booted: AcceptanceServer;
const provider = createScriptedProvider();

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-acc-sync-"));
  booted = await bootAcceptanceServer({ dir, provider: provider.provider });
});

afterAll(async () => {
  await booted.server.close();
  await rm(dir, { recursive: true, force: true });
});

describe("AC-9: a send from tab A streams into tab B", () => {
  it(`delivers each of ${AC9_SENDS} sends and its answer to both tabs`, async () => {
    const result = await runAc9Scenario({ booted, provider, dir });
    expect(result.sendStatuses).toEqual(Array.from({ length: AC9_SENDS }, () => 202));
    expect(result.messageLags).toHaveLength(AC9_SENDS);
    expect(result.answerLags).toHaveLength(AC9_SENDS);
    expect(result.senderSawLastReply).toBe(true);
  }, 60_000);
});
