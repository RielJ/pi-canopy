import { graphNode } from "@/mocks/graph-mock";
import type { TreeNode } from "@pi-canopy/shared/contract/tree/tree";
import { describe, expect, it } from "vitest";
import {
  composerPlaceholder,
  crumbLayout,
  modeChip,
  threadPath,
  type CrumbItem,
} from "../thread-header";

function nodes(...list: TreeNode[]): ReadonlyMap<string, TreeNode> {
  return new Map(list.map((node) => [node.id, node]));
}

/** head › a › b › c › d, a chain five deep. */
const chain = nodes(
  graphNode("head", { title: "Maps and sets in Std" }),
  graphNode("a", { parentId: "head", kind: "fork", title: "Syntax" }),
  graphNode("b", { parentId: "a", kind: "fork", title: "Map patterns" }),
  graphNode("c", { parentId: "b", kind: "side_quest", title: "Rest binding" }),
  graphNode("d", { parentId: "c", kind: "fork", title: "Codegen" }),
);

/** The layout as text: titles, and `…[hidden titles]` for the overflow button. */
function describeLayout(items: readonly CrumbItem[]): string[] {
  return items.map((item) =>
    item.kind === "crumb"
      ? item.node.title
      : `…[${item.nodes.map((node) => node.title).join(", ")}]`,
  );
}

describe("threadPath", () => {
  it("walks parentId from the thread up to the HEAD and returns it root first", () => {
    expect(threadPath(chain, "c").map((node) => node.id)).toEqual(["head", "a", "b", "c"]);
  });

  it("is only the HEAD for the HEAD", () => {
    expect(threadPath(chain, "head").map((node) => node.id)).toEqual(["head"]);
  });

  it("is empty until the thread is listed, and stops at an ancestor not listed yet", () => {
    expect(threadPath(chain, "missing")).toEqual([]);
    const partial = nodes(graphNode("b", { parentId: "a" }), graphNode("c", { parentId: "b" }));
    expect(threadPath(partial, "c").map((node) => node.id)).toEqual(["b", "c"]);
  });

  it("ends on a parent cycle instead of looping", () => {
    const cyclic = nodes(graphNode("x", { parentId: "y" }), graphNode("y", { parentId: "x" }));
    expect(threadPath(cyclic, "x").map((node) => node.id)).toEqual(["y", "x"]);
  });
});

describe("crumbLayout", () => {
  it("shows no parent line on a root", () => {
    expect(crumbLayout(threadPath(chain, "head"), false)).toEqual([]);
    expect(crumbLayout(threadPath(chain, "head"), true)).toEqual([]);
  });

  it("lists every ancestor of a short path on a wide screen, never the thread itself", () => {
    expect(describeLayout(crumbLayout(threadPath(chain, "c"), false))).toEqual([
      "Maps and sets in Std",
      "Syntax",
      "Map patterns",
    ]);
  });

  it("collapses the middle ancestors of a long path into … on a wide screen", () => {
    expect(describeLayout(crumbLayout(threadPath(chain, "d"), false))).toEqual([
      "Maps and sets in Std",
      "…[Syntax, Map patterns]",
      "Rest binding",
    ]);
  });

  it("shows only … › parent on a narrow screen", () => {
    expect(describeLayout(crumbLayout(threadPath(chain, "b"), true))).toEqual([
      "…[Maps and sets in Std]",
      "Syntax",
    ]);
    expect(describeLayout(crumbLayout(threadPath(chain, "a"), true))).toEqual([
      "Maps and sets in Std",
    ]);
  });
});

describe("modeChip", () => {
  it("names the mode, and the execution only when Build skips the queue", () => {
    expect(modeChip({ mode: "discuss", buildExecution: "queued" })).toEqual({
      label: "Discuss",
      title: "Discuss · parallel",
    });
    expect(modeChip({ mode: "build", buildExecution: "queued" })).toEqual({
      label: "Build",
      title: "Build · queued",
    });
    expect(modeChip({ mode: "build", buildExecution: "off_queue" })).toEqual({
      label: "Build · off-queue",
      title: "Build · off-queue",
    });
    expect(modeChip({ mode: "discuss", buildExecution: "off_queue" }).label).toBe("Discuss");
  });

  it("leaves out the execution when asked (Improve chats never queue)", () => {
    expect(modeChip({ mode: "build", buildExecution: "off_queue", withExecution: false })).toEqual({
      label: "Build",
      title: "Build",
    });
  });
});

describe("composerPlaceholder", () => {
  it("follows the mode and execution", () => {
    expect(composerPlaceholder("discuss", "queued")).toBe("Discuss (parallel, off-queue)…");
    expect(composerPlaceholder("discuss", "off_queue")).toBe("Discuss (parallel, off-queue)…");
    expect(composerPlaceholder("build", "queued")).toBe("Build (queued)…");
    expect(composerPlaceholder("build", "off_queue")).toBe("Build (off-queue)…");
  });
});
