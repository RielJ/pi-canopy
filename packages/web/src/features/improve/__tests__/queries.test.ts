import { graphNode } from "@/mocks/graph-mock";
import { describe, expect, it } from "vitest";
import { improveBadgeCount } from "../queries";

const ROOT = "improve-root";

function nodesOf(...list: ReturnType<typeof graphNode>[]) {
  return new Map(list.map((node) => [node.id, node]));
}

describe("improveBadgeCount", () => {
  const nodes = nodesOf(
    graphNode(ROOT, { rootId: ROOT, status: { kind: "discussing" } }),
    graphNode("building", { rootId: ROOT, kind: "side_quest", status: { kind: "building" } }),
    graphNode("queued", {
      rootId: ROOT,
      kind: "side_quest",
      status: { kind: "queued", position: 1 },
    }),
    graphNode("needs", {
      rootId: ROOT,
      kind: "side_quest",
      status: { kind: "needs_you", cause: "ask_user" },
    }),
    graphNode("done", { rootId: ROOT, kind: "side_quest", status: { kind: "done" } }),
    graphNode("archived", {
      rootId: ROOT,
      kind: "side_quest",
      archived: true,
      status: { kind: "building" },
    }),
    // Under an archived or closed driver: put away with it.
    graphNode("in-archived-tree", {
      rootId: ROOT,
      kind: "side_quest",
      archivedInTree: true,
      status: { kind: "needs_you", cause: "ask_user" },
    }),
    graphNode("other-root", { rootId: "r1", kind: "side_quest", status: { kind: "building" } }),
  );

  it("counts the Improve root's running, queued and needs-you threads, not its HEAD nor a put-away tree's", () => {
    expect(improveBadgeCount(nodes, ROOT)).toBe(3);
  });

  it("is 0 before the Improve root exists", () => {
    expect(improveBadgeCount(nodes, null)).toBe(0);
    expect(improveBadgeCount(nodes, undefined)).toBe(0);
  });
});
