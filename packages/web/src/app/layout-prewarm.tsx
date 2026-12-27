import { whenIdle } from "@/lib/when-idle";
import { useEffect } from "react";

/**
 * Pre-warm the graph's ELK worker once the signed-in app is idle, so opening the graph skips the
 * worker's cold start. Renders nothing; mount it under `AuthGate`. The import is dynamic so ELK
 * stays out of the initial chunk, and `prewarmLayoutEngine` runs once per page load and never
 * rejects.
 */
export function LayoutPrewarm(): null {
  useEffect(() => whenIdle(prewarmGraphLayout), []);
  return null;
}

/**
 * Load the graph layout chunk and start its ELK worker. Module-level so the React Compiler,
 * which does not support a dynamic `import()` inside a component, still compiles `LayoutPrewarm`.
 */
function prewarmGraphLayout(): void {
  void import("@/features/graph/layout/prewarm")
    .then(({ prewarmLayoutEngine }) => prewarmLayoutEngine())
    .catch(() => {
      // A failed chunk load only means the first graph layout pays the cold start.
    });
}
