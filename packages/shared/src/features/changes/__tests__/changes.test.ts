import { describe, expect, it } from "vitest";
import {
  ChangesQuerySchema,
  ChangesResponseSchema,
  TreeChangesQuerySchema,
  TreeChangesResponseSchema,
} from "../changes";

const hunk = {
  turn: 2,
  commit: "a41f2c9",
  oldStart: 24,
  newStart: 26,
  lines: [
    { kind: "context", text: "export class HostSession {" },
    { kind: "remove", text: "  private proc: ChildProcess | undefined;" },
    { kind: "add", text: "  private session: AgentSession | undefined;", changedInTurn: 3 },
  ],
};
const node = {
  turns: [
    { turn: 1, recorded: "partly" },
    { turn: 2, recorded: "full" },
  ],
  commits: ["a41f2c9"],
  files: [{ path: "packages/server/src/hosts/session.ts", change: "modified", hunks: [hunk] }],
};

describe("ChangesQuerySchema", () => {
  it("is cumulative with no query and coerces `turn`", () => {
    expect(ChangesQuerySchema.parse({})).toEqual({});
    expect(ChangesQuerySchema.parse({ turn: "2" }).turn).toBe(2);
  });

  it("rejects a turn and a commit together, and a turn below 1", () => {
    expect(ChangesQuerySchema.safeParse({ turn: "1", commit: "a41f2c9" }).success).toBe(false);
    expect(ChangesQuerySchema.safeParse({ turn: "0" }).success).toBe(false);
  });
});

describe("TreeChangesQuerySchema", () => {
  it("takes a node and a turn", () => {
    expect(TreeChangesQuerySchema.parse({ node: "t2", turn: "1" })).toEqual({
      node: "t2",
      turn: 1,
    });
  });

  it("rejects an empty node id", () => {
    expect(TreeChangesQuerySchema.safeParse({ node: "" }).success).toBe(false);
  });
});

describe("ChangesResponseSchema", () => {
  it("parses a node's changes narrowed to a commit", () => {
    const parsed = ChangesResponseSchema.parse({
      ...node,
      scope: { kind: "commit", commit: "a41f2c9" },
    });
    expect(parsed.files[0]?.hunks[0]?.lines[2]?.changedInTurn).toBe(3);
  });

  it("rejects a hunk with no lines and a commit that is not a sha", () => {
    const empty = {
      ...node,
      scope: { kind: "all" },
      files: [{ ...node.files[0], hunks: [{ ...hunk, lines: [] }] }],
    };
    expect(ChangesResponseSchema.safeParse(empty).success).toBe(false);
    expect(
      ChangesResponseSchema.safeParse({ ...node, scope: { kind: "commit", commit: "HEAD" } })
        .success,
    ).toBe(false);
  });
});

describe("TreeChangesResponseSchema", () => {
  const treeNode = {
    ...node,
    threadId: "t2",
    title: "run card",
    modelShortName: "opus-5.5",
    status: { kind: "done" },
    subHeadId: "t5",
  };

  it("parses grouped nodes with a not-ready review gate", () => {
    const parsed = TreeChangesResponseSchema.parse({
      nodes: [treeNode],
      review: { state: "not_ready", nodesDone: 3, nodesTotal: 4 },
    });
    expect(parsed.nodes[0]?.subHeadId).toBe("t5");
  });

  it("rejects more nodes done than in the tree", () => {
    const review = { state: "not_ready", nodesDone: 5, nodesTotal: 4 };
    expect(TreeChangesResponseSchema.safeParse({ nodes: [], review }).success).toBe(false);
  });
});
