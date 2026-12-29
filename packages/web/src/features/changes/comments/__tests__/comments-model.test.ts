import type { DiffHunk, DiffLine, TreeChangesNode } from "@pi-canopy/shared/changes/changes";
import { ThreadIdSchema } from "@pi-canopy/shared/keys";
import { describe, expect, it } from "vitest";
import { numberedLines } from "../../changes-model";
import { hasLines, pickLines, targetOf } from "../comments-model";

const hunk = (...lines: DiffLine[]): DiffHunk => ({
  turn: 1,
  commit: null,
  oldStart: 10,
  newStart: 20,
  lines,
});
const HUNK = hunk(
  { kind: "context", text: "open" },
  { kind: "remove", text: "before" },
  { kind: "add", text: "after", changedInTurn: 3 },
  { kind: "add", text: "more" },
  { kind: "context", text: "close" },
);
const lines = numberedLines(HUNK);
const pick = (side: "old" | "new", from: number, to = from) =>
  pickLines({ path: "a.ts", lines, side, from, to });

describe("picking lines", () => {
  it("quotes one side of the hunk, whichever way the range was dragged", () => {
    const at = { path: "a.ts", side: "new", line: 21, endLine: 23, quote: "after\nmore\nclose" };
    expect(pick("new", 21, 23)).toEqual({ ...at, changedInTurn: 3 });
    expect(pick("new", 23, 21)).toEqual({ ...at, changedInTurn: 3 });
    expect(pick("old", 11)).toEqual({ path: "a.ts", side: "old", line: 11, quote: "before" });
  });

  it("refuses a range that leaves the hunk", () => {
    expect(pick("new", 22, 30)).toBeUndefined();
  });

  it("finds the lines again only while they hold the same code", () => {
    const at = pick("new", 22);
    if (at === undefined) throw new Error("nothing picked");
    expect(hasLines(lines, at)).toBe(true);
    expect(hasLines(lines, { ...at, quote: "other" })).toBe(false);
    expect(hasLines(lines, { ...at, line: 21 })).toBe(false);
  });
});

describe("the node a comment goes to", () => {
  const node = (id: string, ...changed: DiffLine[]): TreeChangesNode => ({
    threadId: ThreadIdSchema.parse(id),
    title: id,
    modelShortName: null,
    status: { kind: "idle" },
    subHeadId: null,
    turns: [],
    commits: [],
    files: [{ path: "a.ts", change: "modified", hunks: [hunk(...changed)] }],
  });
  const target = (at: ReturnType<typeof pick>, ...nodes: TreeChangesNode[]) => {
    if (at === undefined) throw new Error("nothing picked");
    return targetOf({
      at,
      nodeId: "own",
      headId: "own",
      nodes: [node("own", ...HUNK.lines), ...nodes],
      lines,
    });
  };

  it("is the node whose file it is, unless another one changed the line", () => {
    expect(target(pick("new", 21), node("b", { kind: "add", text: "else" }))).toBe("own");
    expect(target(pick("old", 11), node("b", { kind: "add", text: "before" }))).toBe("own");
  });

  it("is the node that replaced an added line, or that wrote an unchanged one", () => {
    expect(target(pick("new", 21), node("b", { kind: "remove", text: "after" }))).toBe("b");
    expect(target(pick("new", 20), node("b", { kind: "add", text: "open" }))).toBe("b");
  });

  // A node below that lands while the head's turn runs: that turn's snapshots show its lines too.
  it("is the node below that added the line, not the head it landed on", () => {
    const at = pick("new", 21);
    const landed = node("b", { kind: "add", text: "after" });
    expect(target(at, landed)).toBe("b");
    const lead = { ...node("own", ...HUNK.lines), subHeadId: null };
    const under = { ...landed, subHeadId: lead.threadId };
    if (at === undefined) throw new Error("nothing picked");
    const from = { at, nodeId: "own", headId: "root", lines };
    expect(targetOf({ ...from, nodes: [lead, under] })).toBe("b");
    expect(targetOf({ ...from, nodes: [lead, landed] })).toBe("own");
  });
});
