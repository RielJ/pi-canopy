import type { ApprovalCard } from "@pi-canopy/shared/contract/cards/cards";
import { describe, expect, it } from "vitest";
import { withApprovals } from "../approval-mock";
import { graphNode, graphPatch } from "../graph-mock";
import { threadView } from "../thread-fixtures";

const approval: ApprovalCard = {
  kind: "approval",
  key: "card:7",
  id: "7",
  callId: "call-1",
  tool: "bash",
  reason: "Adds a git remote.",
  detail: "git remote add up https://example.com/x.git",
  grants: [],
};

describe("withApprovals", () => {
  it("badges a node's waiting calls and leaves other nodes alone", () => {
    const patch = graphPatch({
      upsertNodes: [graphNode("a", {}), graphNode("b", {})],
    });
    const views = { a: threadView({ entries: [], cards: [approval] }) };
    const nodes = withApprovals(patch, views).upsertNodes;
    expect(nodes.map((node) => node.approvals)).toEqual([
      [{ id: "7", tool: "bash", reason: "Adds a git remote." }],
      undefined,
    ]);
  });
});
