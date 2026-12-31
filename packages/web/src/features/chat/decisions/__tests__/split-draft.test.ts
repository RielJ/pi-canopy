import type { SplitAgent } from "@pi-canopy/shared/cards/split";
import { expect, it } from "vitest";
import { agentsOf, draftOf } from "../split-draft";

it("answers with the waits as proposed, also the ones for one thing", () => {
  const agents: SplitAgent[] = [
    { title: "Colours", brief: "Pick them.", mode: "discuss" },
    {
      title: "Page",
      brief: "Use them.",
      mode: "discuss",
      independent: true,
      dependsOn: [0],
      needs: [{ node: "Colours", need: "the red", until: "handed_over" }],
    },
  ];
  expect(agentsOf(draftOf(agents))).toEqual(agents);

  const renamed = draftOf(agents).map((agent) =>
    agent.key === 0 ? { ...agent, title: "Palette" } : agent,
  );
  expect(agentsOf(renamed)[1]?.needs).toEqual([
    { node: "Palette", need: "the red", until: "handed_over" },
  ]);
});
