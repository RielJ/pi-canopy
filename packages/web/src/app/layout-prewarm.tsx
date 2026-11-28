import { useEffect } from "react";

/** Without `requestIdleCallback` (Safari), wait this long after mount instead. */
const FALLBACK_DELAY_MS = 1_500;
/** Run even if the page never goes idle, so a busy page still gets the pre-warm. */
const IDLE_TIMEOUT_MS = 5_000;

/** Run `task` once the browser is idle. Returns a cancel function. */
export function whenIdle(task: () => void): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const id = window.requestIdleCallback(task, { timeout: IDLE_TIMEOUT_MS });
    return () => window.cancelIdleCallback(id);
  }
  const id = window.setTimeout(task, FALLBACK_DELAY_MS);
  return () => window.clearTimeout(id);
}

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
