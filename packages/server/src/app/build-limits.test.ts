import { describe, expect, it } from "vitest";
import { DEFAULT_BUILD_LIMITS } from "@/features/build/queue";
import { createBuildLimitsCache } from "./build-limits";

type Listener = (projectId: string) => void;

function fakeSource() {
  const state = {
    buildCap: 3,
    limits: new Map<string, number | undefined>([
      ["a", 1],
      ["b", undefined],
    ]),
  };
  const listeners = new Set<Listener>();
  return {
    state,
    change(id: string) {
      for (const listener of listeners) listener(id);
    },
    source: {
      list: () => [...state.limits.keys()].map((id) => ({ id })),
      globalSettings: async () => ({ buildCap: state.buildCap }),
      projectSettings: async (id: string) => ({ buildLimit: state.limits.get(id) }),
      subscribe: (listener: Listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };
}

describe("createBuildLimitsCache", () => {
  it("serves the defaults until the projects service exists", () => {
    const cache = createBuildLimitsCache(() => {
      throw new Error("projects service is not ready");
    });
    expect(cache.limits()).toBe(DEFAULT_BUILD_LIMITS);
  });

  it("loads the global cap and project limits, and follows changes", async () => {
    const fake = fakeSource();
    const cache = createBuildLimitsCache(() => fake.source);
    cache.limits();
    await cache.settled();
    expect(cache.limits().globalCap).toBe(3);
    expect(cache.limits().projectLimit("a")).toBe(1);
    expect(cache.limits().projectLimit("b")).toBeUndefined();

    fake.state.buildCap = 4;
    fake.state.limits.set("b", 2);
    fake.change("b");
    await cache.settled();
    expect(cache.limits().globalCap).toBe(4);
    expect(cache.limits().projectLimit("b")).toBe(2);
  });
});
