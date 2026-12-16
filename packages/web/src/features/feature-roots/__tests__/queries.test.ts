import { graphNode } from "@/mocks/graph-mock";
import { describe, expect, it } from "vitest";
import { rootsMayHaveChanged } from "../queries";

const root = graphNode("r1", { rootId: "r1", status: { kind: "idle" } });
const child = graphNode("c1", { rootId: "r1", parentId: "r1", status: { kind: "building" } });
const nodes = (...list: ReturnType<typeof graphNode>[]) => new Map(list.map((n) => [n.id, n]));

describe("rootsMayHaveChanged", () => {
  it("refetches when a child node finishes, so Graft into <base> can appear", () => {
    const before = nodes(root, child);
    const after = nodes(root, { ...child, status: { kind: "done" } });
    expect(rootsMayHaveChanged(after, before, "r1")).toBe(true);
  });

  it("refetches when the root node changes or a node is added", () => {
    expect(rootsMayHaveChanged(nodes({ ...root }, child), nodes(root, child), "r1")).toBe(true);
    expect(rootsMayHaveChanged(nodes(root, child), nodes(root), "r1")).toBe(true);
  });

  it("does not refetch when a child changes without changing its status kind", () => {
    const before = nodes(root, child);
    const after = nodes(root, { ...child, title: "Renamed" });
    expect(rootsMayHaveChanged(after, before, "r1")).toBe(false);
  });
});
