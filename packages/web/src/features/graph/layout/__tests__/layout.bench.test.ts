/**
 * Spec §6.7 budget: layout < 300 ms for 500 nodes (AC-10). Runs in `just bench` only. Measured
 * here on this thread; the in-browser worker time is in the M3 report.
 *
 * Reports the first call and the warm median separately: the first call pays ELK's cold start
 * and JIT, which the app pre-warms on idle (`prewarm.ts`), so the user mostly sees the warm time.
 */
import ELK from "elkjs/lib/elk.bundled.js";
import { describe, expect, it } from "vitest";
import { growRootGraph } from "@/mocks/graph-mock";
import { layoutGraph } from "../layout";

const WARM_RUNS = 5;

function median(values: readonly number[]): number {
  const sorted = values.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

describe("layoutGraph budget", () => {
  it("lays out 500 nodes within budget, cold and warm", async ({ annotate }) => {
    // The bundled build runs ELK on this thread; the app runs the same code in a Web Worker.
    // A fresh instance per test, so the first call below is a true cold call.
    const elk = new ELK();
    const graph = growRootGraph({ rootId: "big", count: 500, seed: 7, now: 0 });

    const first = await layoutGraph({ elk, ...graph });
    expect(first.positions.size).toBe(500);
    const warm: number[] = [];
    for (let i = 0; i < WARM_RUNS; i += 1) {
      const { positions, ms } = await layoutGraph({ elk, ...graph });
      expect(positions.size).toBe(500);
      warm.push(ms);
    }
    const warmMedian = median(warm);
    const line =
      `layout 500 nodes: first ${first.ms.toFixed(0)} ms, ` +
      `warm median ${warmMedian.toFixed(0)} ms (${warm.map((ms) => ms.toFixed(0)).join(", ")})`;
    await annotate(line);
    process.stdout.write(`${line}\n`);
    expect(first.ms).toBeLessThan(300);
    expect(warmMedian).toBeLessThan(100);
  });
});
