import type { ElkNode } from "elkjs/lib/elk-api";
import { beforeEach, describe, expect, it, vi } from "vitest";

type Layout = (graph: ElkNode) => Promise<ElkNode>;

// `vi.hoisted`: `vi.mock` runs before the module body, so its factory can't see plain consts.
const { layout, layoutEngine } = vi.hoisted(() => {
  const layout = vi.fn<Layout>(async (graph) => graph);
  const layoutEngine = vi.fn<() => { layout: Layout }>(() => ({ layout }));
  return { layout, layoutEngine };
});
// Safe under isolate: false: every test calls vi.resetModules() and imports ./prewarm afresh.
// eslint-disable-next-line vitest/no-restricted-vi-methods
vi.mock("../layout-engine", () => ({ layoutEngine }));

/** A fresh copy of the module, so each test starts with no pre-warm done. */
async function loadPrewarm() {
  vi.resetModules();
  const { prewarmLayoutEngine } = await import("../prewarm");
  return prewarmLayoutEngine;
}

describe("prewarmLayoutEngine", () => {
  beforeEach(() => {
    layout.mockClear();
    layoutEngine.mockClear();
  });

  it("creates the engine and runs one tiny layout", async () => {
    const prewarm = await loadPrewarm();
    await prewarm();
    expect(layoutEngine).toHaveBeenCalledTimes(1);
    expect(layout).toHaveBeenCalledTimes(1);
    expect(layout.mock.calls[0]?.[0]).toMatchObject({
      children: [{ id: "a" }, { id: "b" }],
      edges: [{ sources: ["a"], targets: ["b"] }],
    });
  });

  it("is a no-op after the first call", async () => {
    const prewarm = await loadPrewarm();
    const first = prewarm();
    const second = prewarm();
    expect(second).toBe(first);
    await second;
    await prewarm();
    expect(layoutEngine).toHaveBeenCalledTimes(1);
    expect(layout).toHaveBeenCalledTimes(1);
  });

  it("swallows a failing layout", async () => {
    layout.mockRejectedValueOnce(new Error("worker failed to load"));
    const prewarm = await loadPrewarm();
    await expect(prewarm()).resolves.toBeUndefined();
  });

  it("swallows a failure to create the engine", async () => {
    layoutEngine.mockImplementationOnce(() => {
      throw new ReferenceError("Worker is not defined");
    });
    const prewarm = await loadPrewarm();
    await expect(prewarm()).resolves.toBeUndefined();
  });
});
