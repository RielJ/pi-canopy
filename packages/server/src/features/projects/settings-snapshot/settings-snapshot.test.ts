/**
 * The settings snapshot (F49, F53, FR-Q1, FR-Q2, FR-S2): project level over global, one load per
 * `refresh`, an older slow load never overwrites a newer one. Ported from the deleted
 * `app/default-models.test.ts` and `app/build-limits.test.ts`.
 */
import {
  type GlobalSettings,
  GlobalSettingsSchema,
  type ProjectSettings,
  ProjectSettingsSchema,
} from "@pi-canopy/shared/projects/settings";
import type { ModelRef } from "@pi-canopy/shared/threads/run-settings";
import { describe, expect, it } from "vitest";
import { DEFAULT_BUILD_LIMITS } from "@/features/build/queue";
import { createSettingsSnapshot, type SettingsSource } from "./settings-snapshot";

const model = (id: string): ModelRef => ({ provider: "faux", id });

type State = {
  global: Partial<GlobalSettings>;
  projects: Record<string, Partial<ProjectSettings> | undefined>;
};

function fakeSource(state: State): SettingsSource {
  return {
    ready: async () => undefined,
    list: () => Object.keys(state.projects).map((id) => ({ id })),
    globalSettings: async () => GlobalSettingsSchema.parse(state.global),
    projectSettings: async (id) =>
      ProjectSettingsSchema.parse({ name: id, baseBranch: "main", ...state.projects[id] }),
  };
}

describe("createSettingsSnapshot", () => {
  it("gives the project's default model, else the global one, else none", async () => {
    const snapshot = createSettingsSnapshot({
      source: () =>
        fakeSource({
          global: { defaultModel: model("g") },
          projects: { a: { defaultModel: model("a") }, b: undefined },
        }),
    });
    await snapshot.refresh();
    expect(snapshot.defaultModel("a")).toEqual(model("a"));
    expect(snapshot.defaultModel("b")).toEqual(model("g"));
    expect(snapshot.defaultModel(undefined)).toEqual(model("g"));
    expect(snapshot.defaultModel("unknown")).toEqual(model("g"));

    const bare = createSettingsSnapshot({
      source: () => fakeSource({ global: {}, projects: { a: undefined } }),
    });
    await bare.refresh();
    expect(bare.defaultModel("a")).toBeUndefined();
  });

  it("shows a change once its refresh resolves", async () => {
    const state: State = { global: {}, projects: { a: undefined } };
    const snapshot = createSettingsSnapshot({ source: () => fakeSource(state) });
    await snapshot.refresh();
    expect(snapshot.defaultModel("a")).toBeUndefined();

    state.projects.a = { defaultModel: model("a2") };
    await snapshot.refresh();
    expect(snapshot.defaultModel("a")).toEqual(model("a2"));
  });

  it("serves the defaults until the projects service exists, and a failed load keeps them", async () => {
    let built: SettingsSource | undefined;
    const snapshot = createSettingsSnapshot({
      source: () => {
        if (built === undefined) throw new Error("projects service is not ready");
        return built;
      },
    });
    expect(snapshot.defaultModel("a")).toBeUndefined();
    expect(snapshot.buildLimits().globalCap).toBe(DEFAULT_BUILD_LIMITS.globalCap);
    expect(snapshot.buildLimits().projectLimit("a")).toBeUndefined();
    expect(snapshot.skillSwitches("a")).toEqual({ skills: {} });
    await expect(snapshot.refresh()).resolves.toBeUndefined();

    built = fakeSource({ global: {}, projects: { a: { defaultModel: model("a") } } });
    await snapshot.refresh();
    expect(snapshot.defaultModel("a")).toEqual(model("a"));
  });

  it("loads the global cap and project limits, and follows changes", async () => {
    const state: State = { global: { buildCap: 3 }, projects: { a: { buildLimit: 1 }, b: {} } };
    const snapshot = createSettingsSnapshot({ source: () => fakeSource(state) });
    await snapshot.refresh();
    expect(snapshot.buildLimits().globalCap).toBe(3);
    expect(snapshot.buildLimits().projectLimit("a")).toBe(1);
    expect(snapshot.buildLimits().projectLimit("b")).toBeUndefined();

    state.global = { buildCap: 4 };
    state.projects.b = { buildLimit: 2 };
    await snapshot.refresh();
    expect(snapshot.buildLimits().globalCap).toBe(4);
    expect(snapshot.buildLimits().projectLimit("b")).toBe(2);
  });

  it("puts a project's skill modes over the global ones", async () => {
    const snapshot = createSettingsSnapshot({
      source: () =>
        fakeSource({
          global: { skills: { x: "off", y: "auto" } },
          projects: { a: { skills: { y: "manual" } } },
        }),
    });
    await snapshot.refresh();
    expect(snapshot.skillSwitches("a")).toEqual({ skills: { x: "off", y: "manual" } });
    expect(snapshot.skillSwitches(undefined)).toEqual({ skills: { x: "off", y: "auto" } });
  });

  it("never lets a slower, older load overwrite a newer one", async () => {
    let release: () => void = () => undefined;
    const slow = new Promise<void>((resolve) => {
      release = resolve;
    });
    let calls = 0;
    const source: SettingsSource = {
      ready: async () => undefined,
      list: () => [],
      globalSettings: async () => {
        calls += 1;
        // The first load reads the old file and stalls; the second reads the new one at once.
        if (calls === 1) {
          await slow;
          return GlobalSettingsSchema.parse({ defaultModel: model("old") });
        }
        return GlobalSettingsSchema.parse({ defaultModel: model("new") });
      },
      projectSettings: async () => undefined,
    };
    const snapshot = createSettingsSnapshot({ source: () => source });
    const older = snapshot.refresh();
    await snapshot.refresh();
    expect(snapshot.defaultModel(undefined)).toEqual(model("new"));
    release();
    await older;
    expect(snapshot.defaultModel(undefined)).toEqual(model("new"));
  });
});
