import { describe, expect, it } from "vitest";
import { HEAD_LABEL, labelPrefix, nodeLabel, parseNodeRef } from "../node-label";
import { type PlacedNode, rowsOf } from "../rows";

const node = (id: string, parentId: string | null, rest: Partial<PlacedNode> = {}): PlacedNode => ({
  id,
  parentId,
  afterId: null,
  waitsFor: [],
  ...rest,
});

describe("rowsOf", () => {
  it("puts work after a lead beside the lead's own nodes", () => {
    const rows = rowsOf([
      node("head", null),
      node("lead", "head"),
      node("in1", "lead"),
      node("in2", "lead", { afterId: "in1" }),
      node("next", "head", { afterId: "lead" }),
    ]);
    expect(Object.fromEntries(rows)).toEqual({ head: 0, lead: 1, in1: 2, in2: 3, next: 2 });
  });

  it("puts a node below a deeper node it waits for", () => {
    const rows = rowsOf([
      node("next", "head", { afterId: "lead", waitsFor: ["in2"] }),
      node("head", null),
      node("lead", "head"),
      node("in1", "lead"),
      node("in2", "lead", { afterId: "in1" }),
    ]);
    expect(rows.get("next")).toBe(4);
  });
});

describe("node labels", () => {
  it("names a node by its lead, row and order of adding", () => {
    expect(nodeLabel({ prefix: labelPrefix({ leadLabel: HEAD_LABEL, row: 4 }), nth: 2 })).toBe(
      "4B",
    );
    expect(nodeLabel({ prefix: labelPrefix({ leadLabel: "3A", row: 4 }), nth: 1 })).toBe("3A.4A");
    const letters = [26, 27, 52, 53, 702, 703].map((nth) => nodeLabel({ prefix: "1", nth }));
    expect(letters).toEqual(["1Z", "1AA", "1AZ", "1BA", "1ZZ", "1AAA"]);
  });

  it("reads an ID in any letter case and a number", () => {
    expect(parseNodeRef(" 3a.4aB ")).toEqual({ kind: "label", label: "3A.4AB" });
    expect(parseNodeRef("head")).toEqual({ kind: "label", label: HEAD_LABEL });
    expect(parseNodeRef("#14")).toEqual({ kind: "number", number: 14 });
    expect(parseNodeRef("14")).toEqual({ kind: "number", number: 14 });
    for (const other of ["", "A4", "3A.", "3A.4", "#3A", "pt_3a", "Fix 3A"]) {
      expect(parseNodeRef(other)).toBeNull();
    }
  });
});
