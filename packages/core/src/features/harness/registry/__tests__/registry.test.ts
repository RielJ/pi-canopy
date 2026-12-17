import { TreeHarnessSchema } from "@pi-canopy/shared/harness";
import { describe, expect, it } from "vitest";
import { FakeHarness } from "@/features/harness/fake/fake-harness";
import { createHarnessRegistry } from "../registry";
import { treeHarnessView } from "../tree-harness";

describe("harness registry", () => {
  it("looks an adapter up by id and reads its flags", () => {
    const fake = new FakeHarness({ off: { fork: "no forks here" } });
    const registry = createHarnessRegistry([{ harness: fake }]);
    const found = registry.get("pi");
    expect(found.ok && found.value).toBe(fake);
    const flags = registry.capabilities("pi");
    expect(flags.ok && flags.value.fork).toEqual({ on: false, reason: "no forks here" });
    expect(flags.ok && flags.value.abort).toEqual({ on: true });
    expect(registry.ids()).toEqual(["pi"]);
  });

  it("answers an unknown id with a typed error", async () => {
    const registry = createHarnessRegistry([]);
    const unknown = { ok: false, error: { kind: "unknown_harness", id: "nope" } };
    expect(registry.get("nope")).toEqual(unknown);
    expect(registry.capabilities("nope")).toEqual(unknown);
    expect(registry.lastHealth("nope")).toEqual(unknown);
    expect(await registry.checkHealth("nope")).toEqual(unknown);
  });

  it("refuses the same id twice", () => {
    expect(() =>
      createHarnessRegistry([{ harness: new FakeHarness() }, { harness: new FakeHarness() }]),
    ).toThrow(/registered twice/);
  });

  it("keeps the last health report", async () => {
    const registry = createHarnessRegistry([{ harness: new FakeHarness() }]);
    expect(registry.lastHealth("pi")).toEqual({ ok: true, value: { kind: "unknown" } });
    await registry.checkHealth("pi");
    expect(registry.lastHealth("pi")).toEqual({ ok: true, value: { kind: "available" } });
  });

  it("shows an offline harness on the tree view, every control off with the reason (FH-1)", async () => {
    const registry = createHarnessRegistry([
      {
        harness: new FakeHarness({
          health: { kind: "unavailable", reason: "pi is not installed.", fixHint: "Install pi." },
        }),
      },
    ]);
    const online = treeHarnessView({ registry, harness: "pi", archived: false });
    expect(online.archived === false && online.capabilities.abort).toEqual({ on: true });

    await registry.checkHealth("pi");
    const view = TreeHarnessSchema.parse(
      treeHarnessView({ registry, harness: "pi", archived: false }),
    );
    expect(view.archived).toBe(false);
    if (view.archived) return;
    expect(view.harness).toBe("pi");
    for (const state of Object.values(view.capabilities)) {
      expect(state).toEqual({
        on: false,
        reason: "The pi harness is offline: pi is not installed. Install pi.",
      });
    }
    expect(treeHarnessView({ registry, harness: "pi", archived: true })).toEqual({
      archived: true,
    });
  });

  it("shows a tree whose harness is not registered as offline", () => {
    const view = treeHarnessView({
      registry: createHarnessRegistry([]),
      harness: "pi",
      archived: false,
    });
    expect(view.archived === false && view.capabilities.fork).toEqual({
      on: false,
      reason: "The pi harness is not registered in this canopy.",
    });
  });

  it("shuts every adapter down", async () => {
    let stopped = 0;
    const registry = createHarnessRegistry([
      { harness: new FakeHarness(), shutdown: async () => void (stopped += 1) },
    ]);
    await registry.shutdown();
    expect(stopped).toBe(1);
  });
});
