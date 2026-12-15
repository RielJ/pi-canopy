/**
 * Pi-engine trees (option1-rewrite.md R4): their rows in `canopy.sqlite`, the per-project engine
 * switch, the node runtime that runs their sessions on tree hosts, and the outbox that delivers
 * prompts to them. Later slices add routes and the graph projection on top.
 */
import path from "node:path";
import type { ServerFeature } from "@/app/feature";
import type { EngineFeature } from "@/features/engine/feature";
import type { PiRootLauncher } from "@/features/feature-roots/launch/feature-launch";
import { type OutboxRuntime, startOutbox } from "@/features/engine/outbox/reconciler";
import { createPiNodeEngine } from "@/features/engine/ports/node-engine-pi";
import type { ThreadsFeature } from "@/features/threads/feature";
import type { ProjectedThread } from "@/features/threads/views/projection";
import { late } from "@/lib/late";
import { EngineSwitch } from "./engine-switch";
import { isPiThreadId } from "./ids";
import { launchPiTree, type PiTreeLaunch } from "./nodes/launch";
import { NodeRuntime } from "./nodes/node-runtime";
import { TreeRows, type NodeRow, type TreeRow } from "./tree-rows";

export type PiTreesFeature = ServerFeature & {
  /** Available from this feature's `routes` hook on. */
  rows(): TreeRows;
  engines(): EngineSwitch;
  nodes(): NodeRuntime;
  /** Writes a new pi tree and queues its HEAD's brief; the HEAD starts once the outbox sends it. */
  launch(launch: PiTreeLaunch): { tree: TreeRow; head: NodeRow };
  /** Feature-root Launch's pi branch. */
  rootLauncher(): PiRootLauncher;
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
  engine: Pick<EngineFeature, "name" | "store" | "router" | "hosts" | "denyLists">;
  threads: Pick<ThreadsFeature, "name" | "projection">;
  now?: () => number;
}): PiTreesFeature {
  const rows = late<TreeRows>("pi tree rows");
  const engines = late<EngineSwitch>("engine switch");
  const nodes = late<NodeRuntime>("node runtime");
  const outbox = late<OutboxRuntime>("outbox");
  return {
    name: "pi-trees",
    requires: [engine.name, threads.name],
    rows: rows.get,
    engines: engines.get,
    nodes: nodes.get,
    launch: (launch) => launchPiTree({ rows: rows.get(), launch, now }),
    rootLauncher: () => ({
      runsOnPi: (projectId) => engines.get().forNewTrees(projectId) === "pi",
      // A pi tree is addressed by its HEAD's `pt_` id: its decimal tree id can match a Durable root.
      isPiRoot: (rootId) => isPiThreadId(rootId) && rows.get().node(rootId) !== undefined,
      launch: (input) =>
        launchPiTree({ rows: rows.get(), launch: { ...input, role: "feature_head" }, now }).head.id,
    }),
    routes({ paths, log }) {
      const store = engine.store();
      const trees = new TreeRows(store, {
        legacyMaxTreeId: () => legacyMaxTreeId(threads.projection().threads()),
        now,
      });
      rows.set(trees);
      engines.set(new EngineSwitch(store, trees, now));
      const runtime = new NodeRuntime({
        rows: trees,
        hosts: () => engine.hosts(),
        router: engine.router(),
        sessionDir: path.join(paths.dataDir, "sessions"),
        denyList: () => engine.denyLists().forHost("tree"),
        log,
      });
      nodes.set(runtime);
      outbox.set(
        startOutbox({
          store,
          engine: createPiNodeEngine(runtime),
          now,
          onError: (err) => log.error({ err }, "pi tree outbox pass failed"),
          onGiveUp: (row, error) =>
            log.warn({ nodeId: row.delivery.nodeId, error }, "pi tree outbox gave up on a message"),
        }),
      );
    },
    close() {
      outbox.peek()?.stop();
      nodes.peek()?.dispose();
    },
  };
}
