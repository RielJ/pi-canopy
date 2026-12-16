import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApiEnv } from "@/app/feature";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { registerEngineRoutes } from "./engine-routes";
import { EngineSwitch } from "./engine-switch";
import { TreeRows } from "./tree-rows";

let store: Store;
let api: Hono<ApiEnv>;

beforeEach(async () => {
  store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  const rows = new TreeRows(store, { legacyMaxTreeId: () => 0, now: () => 1 });
  const engines = new EngineSwitch(store, rows, () => 2);
  api = new Hono<ApiEnv>();
  registerEngineRoutes(api, () => engines);
});

afterEach(() => store.close());

const put = (id: string, body: unknown) =>
  api.request(`/projects/${id}/engine`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

describe("project engine routes", () => {
  it("reads pi by default and saves the engine for new trees", async () => {
    const before = await api.request("/projects/p1/engine");
    expect(await before.json()).toEqual({ engine: "pi" });

    const saved = await put("p1", { requestId: "r1", engine: "durable" });
    expect(saved.status).toBe(200);
    expect(await saved.json()).toEqual({ engine: "durable" });
    expect(await (await api.request("/projects/p1/engine")).json()).toEqual({
      engine: "durable",
    });
    expect(await (await api.request("/projects/p2/engine")).json()).toEqual({ engine: "pi" });
  });

  it("refuses an engine new trees cannot start on", async () => {
    const refused = await put("p1", { requestId: "r1", engine: "archive" });
    expect(refused.status).toBe(400);
  });
});
