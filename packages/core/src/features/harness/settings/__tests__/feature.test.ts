/** The model and harness routes on a real server with a temp `canopy.sqlite` and the fake harness. */
import { ApiErrorSchema } from "@pi-canopy/shared/errors";
import {
  type HarnessSettingsView,
  ListHarnessesResponseSchema,
} from "@pi-canopy/shared/settings/harness-settings";
import { ModelsViewSchema } from "@pi-canopy/shared/settings/models";
import type { DenyEntry } from "@pi-canopy/shared/settings/pi-panel";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FAKE_MODELS, type FakeHarnessOptions } from "@/features/harness/fake/fake-harness";
import { bootProjects, type ProjectsTestServer } from "@/features/projects/testing";
import { removeDir, tempDir } from "@/lib/git/testing/temp-repo";
import { createHarnessSettingsFeature } from "../feature";

let dir: string;
let app: ProjectsTestServer;

const saved = () => app.settings.settings().harnessSettings("pi");

/** A panel that shows what is saved. */
const view = async (): Promise<HarnessSettingsView> => ({
  harness: "pi",
  installed: true,
  health: { state: "ok", summary: "ready" },
  smallModel: saved().smallModel ?? null,
  panel: {
    release: { source: "installed", version: "1.0.0" },
    testedRange: "1.x",
    cacheFix: "none",
    hosts: [],
    denyLists: { interactive: [], tree: saved().denyLists.tree ?? [] },
    defaultDenyLists: { interactive: [], tree: [] },
  },
});

async function boot(fake: FakeHarnessOptions = { settingsView: view }): Promise<void> {
  app = await bootProjects({
    dir,
    fake,
    more: (parts) => [createHarnessSettingsFeature({ ...parts, viewTimeoutMs: 50 })],
  });
}

const errorOf = (res: { status: number; json: unknown }) => ({
  status: res.status,
  ...ApiErrorSchema.parse(res.json).error,
});
const listOf = (res: { json: unknown }) => ListHarnessesResponseSchema.parse(res.json).harnesses;
/** pi's settings, from a list where they loaded. */
const piOf = (res: { json: unknown }) => {
  const [entry] = listOf(res);
  if (entry?.state !== "ready") throw new Error(`pi is ${entry?.state ?? "not listed"}`);
  return entry.settings;
};
const putSmall = (smallModel: unknown) =>
  app.call("PUT", "/harnesses/pi/small-model", { requestId: "small", smallModel });
const putDeny = (entries: readonly DenyEntry[]) =>
  app.call("PUT", "/harnesses/pi/deny-list", { requestId: "deny", hostClass: "tree", entries });

beforeEach(async () => {
  dir = await tempDir("pi-canopy-harnesses-");
});

afterEach(async () => {
  await app.server.close();
  await removeDir(dir);
});

describe("GET /models", () => {
  it("lists the harness's models and its default", async () => {
    await boot();
    const res = await app.call("GET", "/models?harness=pi");
    expect(ModelsViewSchema.parse(res.json)).toEqual({
      harness: "pi",
      models: FAKE_MODELS,
      defaultModel: { provider: "fake", id: "large" },
    });
  });

  it("asks for the project's folder when the request names one", async () => {
    await boot();
    app.settings.settings().insertProject({
      id: "p1",
      name: "Ship",
      path: dir,
      baseBranch: "main",
      createdAt: 1,
      lastUsedAt: 1,
    });
    const models = vi.spyOn(app.fake, "models");
    expect((await app.call("GET", "/models?harness=pi&projectId=p1")).status).toBe(200);
    expect(models).toHaveBeenCalledExactlyOnceWith({ folder: dir });
    expect(errorOf(await app.call("GET", "/models?harness=pi&projectId=nope"))).toMatchObject({
      status: 404,
      code: "not_found",
    });
  });

  it("says what to do when the harness cannot list them", async () => {
    const error = { kind: "unavailable", reason: "No login.", fixHint: "Log in." } as const;
    await boot({ models: { ok: false, error } });
    expect(errorOf(await app.call("GET", "/models?harness=pi"))).toMatchObject({
      status: 503,
      code: "harness_unavailable",
      message: "No login. Log in.",
    });
  });
});

describe("GET /harnesses", () => {
  const failed = { state: "failed", harness: "pi", fixHint: expect.stringContaining("Try again") };
  const cases: { name: string; fake: FakeHarnessOptions; entry: object }[] = [
    {
      name: "fails",
      fake: { settingsView: () => Promise.reject(new Error("broken")) },
      entry: { ...failed, reason: "The pi settings did not load: broken" },
    },
    {
      name: "is slow",
      fake: { settingsView: () => new Promise(() => {}) },
      entry: { ...failed, reason: "The pi settings did not load: no answer in 0.05 s" },
    },
    {
      name: "has no settings",
      fake: {},
      entry: {
        state: "noSettings",
        harness: "pi",
        reason: "The fake harness has no settings panel.",
      },
    },
  ];
  it.each(cases)("still lists a harness that $name, with the reason (F109)", async (each) => {
    await boot(each.fake);
    const res = await app.call("GET", "/harnesses");
    expect(res.status).toBe(200);
    expect(listOf(res)).toEqual([each.entry]);
  });
});

describe("PUT /harnesses/:harness/small-model", () => {
  it("saves, shows and clears the small model, and keeps it after a restart", async () => {
    await boot();
    const small = { provider: "fake", id: "small" };
    expect(piOf(await putSmall(small)).smallModel).toEqual(small);
    await app.server.close();
    await boot();
    expect(piOf(await app.call("GET", "/harnesses")).smallModel).toEqual(small);
    expect(piOf(await putSmall(null)).smallModel).toBeNull();
  });

  it("refuses a model the harness does not list", async () => {
    await boot();
    const res = await putSmall({ provider: "fake", id: "gone" });
    expect(errorOf(res)).toMatchObject({ status: 400, code: "invalid" });
    expect(saved().smallModel).toBeUndefined();
  });
});

describe("PUT /harnesses/pi/deny-list", () => {
  it("replaces one host class's list and leaves the small model alone", async () => {
    await boot();
    await putSmall({ provider: "fake", id: "small" });
    const entry: DenyEntry = { extension: "idle", reason: "noisy", origin: "user" };
    expect(piOf(await putDeny([entry])).panel.denyLists.tree).toEqual([entry]);
    expect(saved()).toEqual({
      smallModel: { provider: "fake", id: "small" },
      denyLists: { tree: [entry] },
    });
    expect(errorOf(await putDeny([entry, entry]))).toMatchObject({ code: "bad_request" });
    expect(piOf(await putDeny([])).panel.denyLists.tree).toEqual([]);
  });
});
