import type { TreeEdge } from "@pi-canopy/shared/tree/tree";

/**
 * `the colour file, not handed over yet`: what a wait is for. Undefined when nothing says so. One
 * that never comes gives only its name: what shows it as paused says that part.
 */
export function waitText({
  need,
  handOver,
}: Pick<TreeEdge, "need" | "handOver">): string | undefined {
  const state =
    handOver === "open" ? "not handed over yet" : handOver === "over" ? "handed over" : undefined;
  const parts = [need, state];
  return parts.filter((part) => part !== undefined).join(", ") || undefined;
}
