/** A Terminal tab's background runs over the routes, on a real pi host. */
import { readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TerminalSendRequestSchema } from "@pi-canopy/shared/terminal/terminal-requests";
import { Hono } from "hono";
import { pino } from "pino";
import { afterAll, expect, it, vi } from "vitest";
import { handleApiError } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import { MultiRunSchema } from "@/features/harness/pi/background/multi-runs-reader";
import { disposePiFixtures } from "@/features/harness/pi/__tests__/pi-contract-fixture";
import type { PiHarness } from "@/features/harness/pi/pi-harness";
import { SessionIdSchema } from "@/features/harness/port/ids";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import { registerBackgroundRoutes } from "@/features/trees/sessions/background-routes";
import { createBackgroundSources } from "@/features/trees/sessions/background-sources";
import { createTabBackgroundRuns } from "../tab-background-runs";
import { PROJECT, terminalFixture } from "./terminal-fixture";

afterAll(disposePiFixtures);
vi.setConfig({ testTimeout: 60_000 });

it("serves a tab's runs, and no file outside a run's folder", async () => {
  const t = await terminalFixture();
  const harness = t.pi.harness as PiHarness;
  const api = new Hono<ApiEnv>();
  api.onError(handleApiError({ log: pino({ level: "silent" }) }));
  registerBackgroundRoutes({
    api,
    sources: createBackgroundSources({
      records: { getThread: () => undefined, getTree: () => undefined },
      registry: createHarnessRegistry([{ harness }]),
      other: createTabBackgroundRuns({
        tabs: () => t.tabs,
        background: harness.terminalAccess().background,
      }),
    }),
  });
  const get = async (path: string) => {
    const res = await api.request(`/threads/${path}`);
    return { status: res.status, body: await res.json() };
  };

  t.pi.script([
    {
      steps: [
        { kind: "background", runId: "bg-1", runKind: "subagent", label: "Scout" },
        { kind: "text", text: "spawned" },
      ],
      usage: null,
    },
  ]);
  const tab = await t.tabs.create(PROJECT, { requestId: "c1", fork: false });
  const runs = `terminal:${tab.id}/background-runs`;
  expect(await get(runs)).toEqual({ status: 200, body: { runs: [] } });
  const message = TerminalSendRequestSchema.parse({ requestId: "m1", text: "spawn" });
  await t.tabs.send(tab.id, message);
  await vi.waitFor(
    async () =>
      expect((await get(runs)).body).toMatchObject({ runs: [{ runId: "bg-1", task: "Scout" }] }),
    { timeout: 20_000, interval: 50 },
  );

  const secret = join(t.pi.root, "secret.md");
  writeFileSync(secret, "secret");
  const runDir = join(t.pi.root, "script", "runs", "bg-1");
  const manifest = join(runDir, "run.json");
  const run = MultiRunSchema.parse(JSON.parse(readFileSync(manifest, "utf8")));
  const outputFile = join(runDir, "out.md");
  const members = run.members.map((member) => ({ ...member, outputFile }));
  writeFileSync(manifest, JSON.stringify({ ...run, members }));
  const output = `${runs}/bg-1/members/A/output`;
  writeFileSync(outputFile, "found it");
  expect(await get(output)).toEqual({
    status: 200,
    body: { text: "found it", truncated: false },
  });
  rmSync(outputFile);
  symlinkSync(secret, outputFile);
  expect(await get(output)).toEqual({ status: 200, body: { truncated: false } });

  const up = encodeURIComponent("../../../secret.md");
  for (const path of [
    `${runs}/bg-1/members/${up}/output`,
    `${runs}/${up}/members/A/output`,
    `${runs}/bg-1/members/%2e%2e/output`,
    `${runs}/bg-1/members/${encodeURIComponent(secret)}/output`,
    "terminal:nope/background-runs",
  ]) {
    // The status alone: a `..` segment is folded away before the router, whose 404 is no JSON.
    const { status } = await api.request(`/threads/${path}`);
    expect({ path, status }).toEqual({ path, status: 404 });
  }
  expect((await get(`${runs}/bg-1/members/A/${up}`)).status).toBe(400);

  t.pi.finishBackground({ sessionId: SessionIdSchema.parse("any"), runId: "bg-1" });
  t.close();
});
