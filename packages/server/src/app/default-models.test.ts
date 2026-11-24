/** The default-models snapshot (F49): project default, else global, refreshed on every change. */
import type { ModelRef } from "@pi-canopy/shared/threads/run-settings";
import { describe, expect, it } from "vitest";
import { createDefaultModelsCache, type DefaultModelsSource } from "./default-models";

const model = (id: string): ModelRef => ({ provider: "faux", id });

function fakeSource(state: {
  global?: ModelRef;
  projects: Record<string, ModelRef | undefined>;
}): DefaultModelsSource & { change(projectId: string): void } {
  const listeners = new Set<(projectId: string) => void>();
  return {
    list: () => Object.keys(state.projects).map((id) => ({ id })),
    globalSettings: async () => (state.global === undefined ? {} : { defaultModel: state.global }),
    projectSettings: async (id) => {
      const own = state.projects[id];
      return own === undefined ? {} : { defaultModel: own };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    change(projectId) {
      for (const listener of listeners) listener(projectId);
    },
  };
}

describe("createDefaultModelsCache", () => {
  it("gives the project's default, else the global one, else none", async () => {
    const source = fakeSource({ global: model("g"), projects: { a: model("a"), b: undefined } });
    const cache = createDefaultModelsCache(() => source);
    await cache.settled();
    expect(cache.model("a")).toEqual(model("a"));
    expect(cache.model("b")).toEqual(model("g"));
    expect(cache.model(undefined)).toEqual(model("g"));

    const bare = createDefaultModelsCache(() => fakeSource({ projects: { a: undefined } }));
    await bare.settled();
    expect(bare.model("a")).toBeUndefined();
  });

  it("reloads on a reported change", async () => {
    const state: { global?: ModelRef; projects: Record<string, ModelRef | undefined> } = {
      projects: { a: undefined },
    };
    const source = fakeSource(state);
    const cache = createDefaultModelsCache(() => source);
    await cache.settled();
    expect(cache.model("a")).toBeUndefined();

    state.projects.a = model("a2");
    source.change("a");
    await cache.settled();
    expect(cache.model("a")).toEqual(model("a2"));
  });

  it("gives no default while the projects service is not built", async () => {
    let built: DefaultModelsSource | undefined;
    const cache = createDefaultModelsCache(() => {
      if (built === undefined) throw new Error("not built");
      return built;
    });
    expect(cache.model("a")).toBeUndefined();
    built = fakeSource({ projects: { a: model("a") } });
    await cache.settled();
    expect(cache.model("a")).toEqual(model("a"));
  });
});
