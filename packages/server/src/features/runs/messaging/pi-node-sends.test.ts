/**
 * The composer's messages and Stop for a pi node (S41c) leave the Durable message service: a `pt_`
 * id goes to `piNodes`. Real server on temp SQLite; the pi side is a recording fake.
 */
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import type { PiNodeSends } from "./pi-node-sends";
import { bootRunsServer, callApi, type RunsServer } from "../testing/runs-server";
import { removeDir, tempDir } from "../tools/testing/temp-repo";

const NODE = "pt_00000000-0000-4000-8000-000000000001";
let dir: string;
let booted: RunsServer | undefined;
let calls: string[];

const fake: PiNodeSends = {
  send: async (nodeId, input) => {
    calls.push(`send ${nodeId} ${input.requestId} ${input.text} ${input.whenBusy}`);
    return { kind: "accepted" };
  },
  abort: async (nodeId) => {
    calls.push(`abort ${nodeId}`);
    return { kind: "accepted" };
  },
};

beforeEach(async () => {
  dir = await tempDir("pi-canopy-pi-node-sends-");
  await mkdir(join(dir, "data"), { recursive: true });
  calls = [];
});

afterEach(async () => {
  await booted?.server.close();
  booted = undefined;
  await removeDir(dir);
});

async function boot(piNodes: PiNodeSends | undefined): Promise<RunsServer> {
  booted = await bootRunsServer({
    dir,
    provider: createScriptedProvider().provider,
    runs: { piNodes: () => piNodes },
  });
  return booted;
}

describe("composer sends to a pi node", () => {
  it("hands messages and Stop to piNodes; interrupt stops first and follows up", async () => {
    const server = await boot(fake);
    const send = (body: object) => callApi(server, "POST", `/threads/${NODE}/messages`, body);

    expect((await send({ requestId: "r1", text: "hi" })).status).toBe(202);
    expect((await send({ requestId: "r2", text: "now", whenBusy: "interrupt" })).status).toBe(202);
    const stop = await callApi(server, "POST", `/threads/${NODE}/abort`, { requestId: "a1" });
    expect(stop.status).toBe(200);
    expect(calls).toEqual([
      `send ${NODE} r1 hi steer`,
      `abort ${NODE}`,
      `send ${NODE} r2 now followUp`,
      `abort ${NODE}`,
    ]);
  });

  it("refuses images, and a pi id while the pi engine is not built", async () => {
    const withPi = await boot(fake);
    const image = { mimeType: "image/png", data: "AAAA" };
    const refused = await callApi(withPi, "POST", `/threads/${NODE}/messages`, {
      requestId: "r1",
      text: "look",
      images: [image],
    });
    expect(refused.status).toBe(409);
    expect(calls).toEqual([]);
    await withPi.server.close();

    const without = await boot(undefined);
    const missing = await callApi(without, "POST", `/threads/${NODE}/messages`, {
      requestId: "r1",
      text: "hi",
    });
    expect(missing.status).toBe(404);
    const stop = await callApi(without, "POST", `/threads/${NODE}/abort`, { requestId: "a1" });
    expect(stop.status).toBe(404);
  });
});
