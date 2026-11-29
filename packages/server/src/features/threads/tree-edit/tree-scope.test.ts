import { describe, expect, it } from "vitest";
import { fakeProjection, fakeThread } from "../views/testing";
import {
  descendantsOf,
  editableNode,
  moveTarget,
  resolveRef,
  treeEditor,
  type Scoped,
} from "./tree-scope";

// HEAD 1 > area 2 (discuss) > { build 3, build 4 > build 5 }; HEAD 1 > build 6 (Done).
const head = fakeThread("1", { kind: "head", parentId: null, lead: "head", mode: "discuss" });
const area = fakeThread("2", {
  kind: "side_quest",
  parentId: "1",
  planId: "plan-area",
  createdAt: 1,
});
const a = fakeThread("3", { kind: "side_quest", parentId: "2", mode: "build", createdAt: 2 });
const b = fakeThread("4", { kind: "side_quest", parentId: "2", mode: "build", createdAt: 3 });
const bChild = fakeThread("5", { kind: "side_quest", parentId: "4", mode: "build", createdAt: 4 });
const done = fakeThread("6", {
  kind: "side_quest",
  parentId: "1",
  mode: "build",
  lifecycle: "completed",
  createdAt: 5,
});
const view = fakeProjection([head, area, a, b, bChild, done]);

function value<T>(scoped: Scoped<T>): T {
  if (!scoped.ok) throw new Error(scoped.message);
  return scoped.value;
}

function message<T>(scoped: Scoped<T>): string {
  return scoped.ok ? "ok" : scoped.message;
}

describe("tree edits: scope", () => {
  it("lists a subtree parents first", () => {
    expect(descendantsOf(view, "1").map(({ id }) => id)).toEqual(["2", "3", "4", "5", "6"]);
    expect(descendantsOf(view, "2").map(({ id }) => id)).toEqual(["3", "4", "5"]);
  });

  it("lets the HEAD and sub-heads of a HEAD-led feature edit, not helpers or Build nodes", () => {
    expect(value(treeEditor(view, "1")).id).toBe("1");
    expect(value(treeEditor(view, "2")).id).toBe("2");
    expect(message(treeEditor(view, "3"))).toBe(
      "Build nodes do not edit the tree; ask your parent.",
    );
    const helper = fakeThread("7", { kind: "fork", parentId: "1", mode: "discuss" });
    expect(message(treeEditor(fakeProjection([head, helper]), "7"))).toContain("Only the HEAD");
    const plain = fakeProjection([fakeThread("1", { kind: "head", parentId: null })]);
    expect(message(treeEditor(plain, "1"))).toContain("Only the HEAD");
  });

  it("resolves thread:<id>, full ids and unique prefixes", () => {
    const nodes = [fakeThread("123"), fakeThread("124"), fakeThread("200")];
    expect(value(resolveRef(nodes, "thread:124")).id).toBe("124");
    expect(value(resolveRef(nodes, "2")).id).toBe("200");
    expect(message(resolveRef(nodes, "12"))).toContain("more than one node");
    expect(message(resolveRef(nodes, "9"))).toContain("not a node below you");
  });

  it("edits only unsettled nodes strictly below the editor", () => {
    const editor = value(treeEditor(view, "2"));
    expect(value(editableNode(view, editor, "thread:5")).id).toBe("5");
    expect(message(editableNode(view, editor, "2"))).toContain("not a node below you");
    expect(message(editableNode(view, editor, "6"))).toContain("not a node below you");
    expect(message(editableNode(view, value(treeEditor(view, "1")), "6"))).toBe(
      '"t" is Done; Done nodes are not edited. Judge it with reopen_child.',
    );
  });

  it("moves within the editor's subtree, never under the node itself", () => {
    const editor = value(treeEditor(view, "2"));
    expect(value(moveTarget(view, editor, b, "3")).id).toBe("3");
    expect(value(moveTarget(view, editor, bChild, "2")).id).toBe("2");
    expect(message(moveTarget(view, editor, b, "5"))).toBe('"t" cannot move under itself.');
    expect(message(moveTarget(view, editor, b, "1"))).toContain("not a node below you");
    const headEditor = value(treeEditor(view, "1"));
    expect(message(moveTarget(view, headEditor, a, "6"))).toContain("is Done");
  });

  it("does not move a fork, whose conversation holds its parent's history", () => {
    const fork = fakeThread("7", { kind: "fork", parentId: "2", mode: "build" });
    const editor = value(treeEditor(fakeProjection([head, area, a, fork]), "1"));
    expect(message(moveTarget(fakeProjection([head, area, a, fork]), editor, fork, "3"))).toContain(
      "cannot move",
    );
  });
});
