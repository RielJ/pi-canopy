import type { CompletionView } from "@pi-canopy/shared/api/views";
import type { ThreadRuntime } from "../lifecycle/derive-status";

/** A thread's completion turn for the API rows (§12.3); undefined when none is running or failed. */
function completionView(
  runtime: Pick<ThreadRuntime, "completing" | "completionFailure">,
): CompletionView | undefined {
  if (runtime.completing) return { state: "running" };
  if (runtime.completionFailure !== null) {
    return { state: "failed", error: runtime.completionFailure };
  }
  return undefined;
}

/** The optional `completion` row field, left out when there is none. */
export function withCompletion(runtime: Pick<ThreadRuntime, "completing" | "completionFailure">): {
  completion?: CompletionView;
} {
  const completion = completionView(runtime);
  return completion === undefined ? {} : { completion };
}
