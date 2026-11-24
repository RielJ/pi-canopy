import type { ElkNode } from "elkjs/lib/elk-api";
import { LAYOUT_OPTIONS } from "./layout";
import { layoutEngine } from "./layout-engine";

/** Two cards and one edge: enough to load, parse and JIT the ELK layered code path. */
const WARM_GRAPH: ElkNode = {
  id: "prewarm",
  layoutOptions: LAYOUT_OPTIONS,
  children: [
    { id: "a", width: 260, height: 96 },
    { id: "b", width: 260, height: 96 },
  ],
  edges: [{ id: "a-b", sources: ["a"], targets: ["b"] }],
};

let prewarm: Promise<void> | undefined;

/**
 * Create the ELK worker and run one tiny layout, so the 1.6 MB worker download, parse and JIT
 * happen before the user opens the graph. Runs once per page load; later calls return the same
 * promise. Never rejects: a failed pre-warm only means the first real layout pays the cold start.
 *
 * Calls `elk.layout` directly, not `layoutGraph`, so the first-layout measure stays on the first
 * real layout.
 */
export function prewarmLayoutEngine(): Promise<void> {
  prewarm ??= (async () => {
    try {
      // `structuredClone`: ELK writes positions into the graph it is given.
      await layoutEngine().layout(structuredClone(WARM_GRAPH));
    } catch {
      // Swallowed on purpose: see above.
    }
  })();
  return prewarm;
}
