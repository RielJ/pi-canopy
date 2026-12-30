import { SAMPLE_DRAWN, SAMPLE_TREE } from "@pi-canopy/shared/places/sample-tree";
import { expect, it } from "vitest";
import { THREAD } from "../../read-model/__tests__/views-testing";
import type { ThreadRecord } from "../../records/thread-records";
import { createListNodesTool } from "../list-nodes";

// The graph's half of this check is in `web/src/features/graph/layout/__tests__/layout.test.ts`.
it("shows the sample tree as the graph draws it", async () => {
  const threads = SAMPLE_TREE.map(({ dependsOn, ...place }, order): ThreadRecord => ({
    ...THREAD,
    ...place,
    treeId: "head",
    label: place.id,
    title: place.id,
    dependsOn: [...dependsOn],
    order,
  }));
  const { prepare } = createListNodesTool({
    records: {
      getThread: (id) => threads.find((thread) => thread.id === id),
      listThreads: () => threads,
    },
  });
  const call = await prepare({}, "head");
  if (call.kind !== "ready") throw new Error("list_nodes refused its arguments");
  const outcome = JSON.stringify(call.run({ threadId: "head", key: "c1" }));

  // Each line starts with two spaces per lead above it: a node with no `after` is below that lead.
  const leads: string[] = ["head"];
  const drawn = [...outcome.matchAll(/( *)- (\w+) [^[]*\[[^\]]*row (\d+)(?:; after (\w+))?/g)].map(
    ([, indent = "", id = "", row, after]) => {
      const depth = indent.length / 2;
      leads.splice(depth + 1, leads.length, id);
      return { id, above: after ?? leads[depth], row: Number(row) };
    },
  );
  expect(drawn.toSorted((a, b) => a.id.localeCompare(b.id))).toEqual(
    SAMPLE_DRAWN.toSorted((a, b) => a.id.localeCompare(b.id)),
  );
});
