import { graphNode } from "@/mocks/graph-mock";
import type { GraphNode } from "@pi-canopy/shared/api/views";
import { describe, expect, it } from "vitest";
import {
  composerPlaceholder,
  crumbLayout,
  headerSubline,
  threadPath,
  type CrumbItem,
} from "./thread-header";

function nodes(...list: GraphNode[]): ReadonlyMap<string, GraphNode> {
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
  it("shows no crumbs on a root", () => {
    expect(crumbLayout(threadPath(chain, "head"), false)).toEqual([]);
    expect(crumbLayout(threadPath(chain, "head"), true)).toEqual([]);
  });

  it("shows every crumb of a short path on a wide screen", () => {
    expect(describeLayout(crumbLayout(threadPath(chain, "c"), false))).toEqual([
      "Maps and sets in Std",
      "Syntax",
      "Map patterns",
      "Rest binding",
    ]);
  });

  it("collapses the middle of a long path into … on a wide screen", () => {
    expect(describeLayout(crumbLayout(threadPath(chain, "d"), false))).toEqual([
      "Maps and sets in Std",
      "…[Syntax, Map patterns]",
      "Rest binding",
      "Codegen",
    ]);
  });

  it("shows only … › parent › current on a narrow screen", () => {
    expect(describeLayout(crumbLayout(threadPath(chain, "b"), true))).toEqual([
      "…[Maps and sets in Std]",
      "Syntax",
      "Map patterns",
    ]);
    expect(describeLayout(crumbLayout(threadPath(chain, "a"), true))).toEqual([
      "Maps and sets in Std",
      "Syntax",
    ]);
  });
});

describe("headerSubline", () => {
  it("is model · Mode · execution", () => {
    expect(
      headerSubline({ model: "gemini-4-neon", mode: "discuss", buildExecution: "queued" }),
    ).toBe("gemini-4-neon · Discuss · parallel");
    expect(headerSubline({ model: "opus", mode: "build", buildExecution: "queued" })).toBe(
      "opus · Build · queued",
    );
    expect(headerSubline({ model: "opus", mode: "build", buildExecution: "off_queue" })).toBe(
      "opus · Build · off-queue",
    );
    expect(headerSubline({ model: "opus", mode: "discuss", buildExecution: "off_queue" })).toBe(
      "opus · Discuss · parallel",
    );
  });

  it("shows the status instead of the execution when given one (Improve, W13.4)", () => {
    expect(
      headerSubline({
        model: "opus",
        mode: "build",
        buildExecution: "queued",
        status: { kind: "done" },
      }),
    ).toBe("opus · Build · Done");
  });

  it("adds about <short SHA> on a root and leaves out a missing model", () => {
    expect(
      headerSubline({
        model: "gemini-4-neon",
        mode: "discuss",
        buildExecution: "queued",
        baseShortSha: "6df2a91",
      }),
    ).toBe("gemini-4-neon · Discuss · parallel · about 6df2a91");
    expect(headerSubline({ model: null, mode: "discuss", buildExecution: "queued" })).toBe(
      "Discuss · parallel",
    );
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
