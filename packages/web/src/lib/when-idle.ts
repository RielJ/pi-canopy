/** Without `requestIdleCallback` (Safari), wait this long after mount instead. */
const FALLBACK_DELAY_MS = 1_500;
/** Run even if the page never goes idle, so a busy page still gets the work done. */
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
