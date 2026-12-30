/** The place of a new node that only says which siblings it waits for or continues. */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { NewThread, ThreadRecord } from "../records/thread-records";
import { isOpen } from "./child-state";

/**
 * It comes after the one of them furthest down, or the last made of several there. It waits for
 * what it names in `waits`; of what it only continues, the finished ones are kept as waits, so
 * their work and reports still reach it.
 */
export function placeByLinks({
  siblings,
  waits,
  continues = [],
}: {
  /** Every node with the same parent. */
  readonly siblings: readonly ThreadRecord[];
  readonly waits: readonly ThreadId[];
  readonly continues?: readonly ThreadId[];
}): Required<Pick<NewThread, "afterId" | "startedEarly" | "dependsOn">> {
  const byId = new Map(siblings.map((node) => [node.id, node]));
  const depthOf = (node: ThreadRecord): number => {
    const passed = new Set([node.id]);
    for (let { afterId } = node; afterId !== null && !passed.has(afterId);) {
      passed.add(afterId);
      afterId = byId.get(afterId)?.afterId ?? null;
    }
    return passed.size;
  };
  const [after] = [...new Set([...waits, ...continues])]
    .flatMap((id) => byId.get(id) ?? [])
    .map((node) => ({ node, depth: depthOf(node) }))
    .toSorted((a, b) => b.depth - a.depth || b.node.number - a.node.number)
    .map(({ node }) => node);
  const finished = continues.filter((id) => {
    const node = byId.get(id);
    return node !== undefined && !isOpen(node);
  });
  return {
    afterId: after?.id ?? null,
    startedEarly: after !== undefined && isOpen(after) && !waits.includes(after.id),
    dependsOn: [...waits, ...finished],
  };
}
