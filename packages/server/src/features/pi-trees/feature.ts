/**
 * Pi-engine trees (option1-rewrite.md R4): their rows in `canopy.sqlite` and the per-project engine
 * switch. Later slices add the node runtime, routes and graph projection on top.
 */
import type { ServerFeature } from "@/app/feature";
import type { EngineFeature } from "@/features/engine/feature";
import type { ThreadsFeature } from "@/features/threads/feature";
import type { ProjectedThread } from "@/features/threads/views/projection";
import { late } from "@/lib/late";
import { EngineSwitch } from "./engine-switch";
import { TreeRows } from "./tree-rows";

export type PiTreesFeature = ServerFeature & {
  /** Available from this feature's `routes` hook on. */
  rows(): TreeRows;
  engines(): EngineSwitch;
};

/** The largest Durable thread id, or 0 when there are none. Durable ids are decimal. */
export function legacyMaxTreeId(threads: readonly ProjectedThread[]): number {
  let max = 0;
  for (const thread of threads) {
    const id = Number(thread.id);
    if (Number.isSafeInteger(id) && id > max) max = id;
  }
  return max;
}

export function createPiTreesFeature({
  engine,
  threads,
  now = Date.now,
}: {
  engine: Pick<EngineFeature, "name" | "store">;
  threads: Pick<ThreadsFeature, "name" | "projection">;
  now?: () => number;
}): PiTreesFeature {
  const rows = late<TreeRows>("pi tree rows");
  const engines = late<EngineSwitch>("engine switch");
  return {
    name: "pi-trees",
    requires: [engine.name, threads.name],
    rows: rows.get,
    engines: engines.get,
    routes() {
      const store = engine.store();
      const trees = new TreeRows(store, {
        legacyMaxTreeId: () => legacyMaxTreeId(threads.projection().threads()),
        now,
      });
      rows.set(trees);
      engines.set(new EngineSwitch(store, trees, now));
    },
  };
}
