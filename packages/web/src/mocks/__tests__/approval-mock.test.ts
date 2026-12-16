import type { PendingApproval } from "@pi-canopy/shared/threads/approval";
import { describe, expect, it } from "vitest";
import { withApprovals } from "../approval-mock";
import { graphNode, graphPatch } from "../graph-mock";

const approval: PendingApproval = {
  taskId: 7,
  callId: "call-1",
  tool: "bash",
  reason: "Adds a git remote.",
  detail: "git remote add up https://example.com/x.git",
};

describe("withApprovals", () => {
  it("adds a node's waiting calls and leaves other nodes alone", () => {
    const patch = graphPatch({
      upsertNodes: [graphNode("a", {}), graphNode("b", {})],
    });
    const nodes = withApprovals(patch, new Map([["a", [approval]]])).upsertNodes ?? [];
    expect(nodes.map((node) => node.approvals)).toEqual([[approval], undefined]);
  });
});
