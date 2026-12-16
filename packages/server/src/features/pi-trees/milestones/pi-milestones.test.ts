import { describe, expect, it } from "vitest";
import pino from "pino";
import type { DriverProgress } from "@pi-canopy/shared/api/views";
import { type MilestoneInput, watchMilestoneFeed } from "@/features/improve/driver/milestones";
import { IN_MEMORY, openStore } from "@/features/store/open-store";
import { TreeRows } from "../tree-rows";
import { piMilestoneFeed, piMilestoneTree, piTreeEvents } from "./pi-milestones";

const DONE: DriverProgress = { done: 2, total: 2, needsYou: 0 };
const HALF: DriverProgress = { done: 1, total: 2, needsYou: 0 };

async function world() {
  const store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
  const rows = new TreeRows(store, { legacyMaxTreeId: () => 0, now: () => 5 });
  const drivers = new Map<string, string>();
  const progress = new Map<string, DriverProgress>();
  const merged = new Set<string>();
  const closed = new Set<string>();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of listeners) listener();
  };
  const readers = {
    driver: (rootId: string) => {
      const driverId = drivers.get(rootId);
      return driverId === undefined ? undefined : { driverId };
    },
    progress: (rootId: string) => progress.get(rootId) ?? HALF,
    merged: (rootId: string) => merged.has(rootId),
    closed: (rootId: string) => closed.has(rootId),
  };
  const launch = (title: string, driverId?: string) => {
    const { root } = rows.createTree({
      projectId: "p",
      engine: "pi",
      title,
      root: { role: "feature_head", title, cwd: "/repo" },
    });
    if (driverId !== undefined) drivers.set(root.id, driverId);
    return root.id;
  };
  const written: MilestoneInput[] = [];
  const start = () =>
    watchMilestoneFeed({
      feed: piMilestoneFeed({
        rows: () => rows,
        readers,
        ready: async () => {},
        subscribe: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      }),
      append: async (input) => {
        written.push(input);
      },
      log: pino({ level: "silent" }),
    });
  return { rows, readers, progress, merged, closed, launch, changed, written, start };
}

describe("piTreeEvents", () => {
  it("is done once Merge into base would accept the tree, and done before merged", () => {
    const readers = (progress: DriverProgress, merged = false, closed = false) => ({
      progress: () => progress,
      merged: () => merged,
      closed: () => closed,
    });
    expect(piTreeEvents("r", readers(HALF))).toEqual(["launched"]);
    expect(piTreeEvents("r", readers({ ...DONE, needsYou: 1 }))).toEqual(["launched"]);
    expect(piTreeEvents("r", readers(DONE))).toEqual(["launched", "done"]);
    expect(piTreeEvents("r", readers(HALF, true))).toEqual(["launched", "done", "merged"]);
    expect(piTreeEvents("r", readers(HALF, false, true))).toEqual(["launched", "closed"]);
  });
});

describe("pi milestone feed", () => {
  it("writes nothing for trees from before boot, then each new event of a driven tree once", async () => {
    const w = await world();
    const old = w.launch("Old", "driver");
    w.progress.set(old, DONE);
    w.launch("Undriven");
    const watcher = w.start();
    await watcher.settled();
    expect(w.written).toEqual([]);

    const fresh = w.launch("Fresh", "driver");
    w.changed();
    await watcher.settled();
    w.progress.set(fresh, DONE);
    w.changed();
    w.changed();
    await watcher.settled();
    w.merged.add(fresh);
    w.closed.add(old);
    w.changed();
    await watcher.settled();
    watcher.stop();

    expect(w.written.map(({ rootId, event }) => [rootId, event])).toEqual([
      [fresh, "launched"],
      [fresh, "done"],
      [old, "closed"],
      [fresh, "merged"],
    ]);
  });

  it("names the tree by its title and driver", async () => {
    const w = await world();
    const rootId = w.launch("Faster search", "driver-1");
    expect(piMilestoneTree(w.rows, w.readers.driver, rootId)).toEqual({
      title: "Faster search",
      driverId: "driver-1",
    });
    expect(piMilestoneTree(w.rows, () => undefined, rootId)).toBeUndefined();
  });
});
