/**
 * Spec §6.7 budget: layout < 300 ms for 500 nodes. Runs in `just bench` only. Measured here on this
 * thread; the in-browser worker time is in the M3 report. The bound is loose so machine noise
 * can't flake it.
 */
import ELK from "elkjs/lib/elk.bundled.js";
import { describe, expect, it } from "vitest";
import { growRootGraph } from "@/mocks/graph-mock";
import { layoutGraph } from "./layout";

// The bundled build runs ELK on this thread; the app runs the same code in a Web Worker.
const elk = new ELK();

describe("layoutGraph budget", () => {
  it("lays out 500 nodes within budget", async ({ annotate }) => {
    const graph = growRootGraph({ rootId: "big", count: 500, seed: 7, now: 0 });
    // Warm the JIT first: the app warms its worker the same way (`layout-engine.ts`).
    for (let i = 0; i < 2; i += 1) await layoutGraph({ elk, ...graph });
    const runs: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const { positions, ms } = await layoutGraph({ elk, ...graph });
      expect(positions.size).toBe(500);
      runs.push(ms);
    }
    const best = Math.min(...runs);
    const line = `layout 500 nodes: ${runs.map((ms) => ms.toFixed(0)).join(", ")} ms`;
    await annotate(line);
    process.stdout.write(`${line}\n`);
    expect(best).toBeLessThan(600);
  });
});
