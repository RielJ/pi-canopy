/**
 * The export's view of the Durable path, built from the same code that serves it today: the list
 * rows from `GET /threads`, the graph from the `graph` topic's builder, and each thread's
 * `thread.value` through a conversation watch, with forks and plans as `thread.forks` and
 * `thread.plans` send them. The watch asks for every entry, not the topic's 50-entry window.
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { PlanStore } from "@/features/plans/plan-store";
import { planViews } from "@/features/plans/plan-views";
import { buildGraph, type GraphOptions } from "@/features/sync/graph";
import { forkGroupViews } from "@/features/threads/forks/fork-views";
import type { ThreadProjection } from "@/features/threads/views/projection";
import type { DurableSource } from "./export-durable";

/** More entries than any conversation holds, so the window starts at the first one. */
const WHOLE_TRANSCRIPT = 2 ** 40;

export function durableSource({
  harness,
  projection,
  plans,
  rows,
  graphOptions,
  context,
}: {
  harness: Harness;
  projection: ThreadProjection;
  plans: PlanStore;
  rows: DurableSource["rows"];
  graphOptions: GraphOptions;
  context: Context;
}): DurableSource {
  return {
    rows,
    graph() {
      const graph = buildGraph(projection, graphOptions);
      return { nodes: graph.nodes.values(), edges: graph.edges.values() };
    },
    async thread(threadId) {
      const thread = projection.thread(threadId);
      if (thread === undefined) return undefined;
      const conversation = await harness.conversation(thread.conversationId, context);
      if (conversation === undefined) return undefined;
      const handle = await conversation.watch(context, { min: WHOLE_TRANSCRIPT });
      try {
        return {
          value: handle.value,
          forks: forkGroupViews(projection, threadId),
          plans: planViews(projection, plans.list(threadId)),
        };
      } finally {
        await handle.stop();
      }
    },
  };
}
