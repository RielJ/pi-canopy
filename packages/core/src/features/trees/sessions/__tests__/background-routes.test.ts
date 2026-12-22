/** The background-run routes: a node's runs come from its harness, other threads from their owner. */
import type { BackgroundRun } from "@pi-canopy/shared/background-runs/background-runs";
import { Hono } from "hono";
import { pino } from "pino";
import { afterEach, beforeEach, expect, it } from "vitest";
import { handleApiError } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import { registerBackgroundRoutes } from "../background-routes";
import { createBackgroundSources, type OtherBackgroundRuns } from "../background-sources";
import { createNodeFixture, type NodeFixture } from "./node-testing";

const RUN: BackgroundRun = {
  runId: "r1",
  kind: "subagent",
  task: "Scout",
  createdAt: 1,
  members: [
    {
      key: "A",
      label: "Scout",
      model: "fake/large",
      status: "done",
      followups: 0,
      tokens: null,
      cost: null,
      startedAt: 1,
      updatedAt: 2,
      hasOutput: true,
    },
  ],
};

let fx: NodeFixture;
beforeEach(async () => {
  fx = await createNodeFixture();
});
afterEach(() => fx.close());

function client(other?: OtherBackgroundRuns) {
  const api = new Hono<ApiEnv>();
  api.onError(handleApiError({ log: pino({ level: "silent" }) }));
  const { records, registry } = fx;
  registerBackgroundRoutes({ api, sources: createBackgroundSources({ records, registry, other }) });
  return async (path: string) => {
    const res = await api.request(`/threads/${path}`);
    return { status: res.status, body: await res.json() };
  };
}

it("serves a node's runs and one member's files", async () => {
  const get = client();
  const runs = `${fx.headId}/background-runs`;
  expect(await get(runs)).toEqual({ status: 200, body: { runs: [] } });

  const session = await fx.nodes.sessions.ensureSession(fx.headId);
  if (!session.ok) throw new Error(session.error.message);
  fx.fake.store.sessions.get(session.value.sessionId)?.backgroundRuns.push(RUN);

  expect(await get(runs)).toEqual({ status: 200, body: { runs: [RUN] } });
  expect(await get(`${runs}/r1/members/A/output`)).toEqual({
    status: 200,
    body: { text: "(output)", truncated: false },
  });
  expect((await get(`${runs}/r1/members/B/output`)).status).toBe(404);
  expect((await get(`${runs}/r2/members/A/output`)).status).toBe(404);
  expect((await get(`${runs}/r1/members/A/run.json`)).status).toBe(400);
  expect((await get("nope/background-runs")).status).toBe(404);
  expect((await get("nope/background-runs/r1/members/A/output")).status).toBe(404);
});

it("asks the other owner first", async () => {
  const get = client({
    harness: () => undefined,
    memberTranscript: async () => undefined,
    runs: async (id) => (id === "terminal:t1" ? [RUN] : undefined),
    memberFile: async ({ id }) =>
      id === "terminal:t1" ? { text: "from the tab", truncated: false } : undefined,
  });
  expect((await get("terminal:t1/background-runs")).body).toEqual({ runs: [RUN] });
  expect((await get("terminal:t1/background-runs/r1/members/A/prompt")).body).toEqual({
    text: "from the tab",
    truncated: false,
  });
  expect((await get(`${fx.headId}/background-runs`)).body).toEqual({ runs: [] });
});
