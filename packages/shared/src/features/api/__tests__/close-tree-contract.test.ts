import { describe, expect, it } from "vitest";
import { MAX_CLOSE_REASON_LENGTH, ThreadDocSchema } from "../../threads/thread-doc";
import {
  ApiErrorSchema,
  apiRoutes,
  CloseTreeRequestSchema,
  CloseTreeResponseSchema,
} from "../endpoints";
import { GraphNodeSchema } from "../views";

describe("Close / Reopen a tree contract", () => {
  it("routes Close and Reopen on the thread id", () => {
    expect(apiRoutes.closeTree).toMatchObject({ method: "POST", path: "/threads/:id/close-tree" });
    expect(apiRoutes.reopenTree).toMatchObject({
      method: "POST",
      path: "/threads/:id/reopen-tree",
    });
  });

  it("takes an outcome and an optional trimmed reason", () => {
    expect(
      CloseTreeRequestSchema.parse({ requestId: "r-1", outcome: "done", reason: "  shipped " }),
    ).toEqual({ requestId: "r-1", outcome: "done", reason: "shipped" });
    expect(CloseTreeRequestSchema.safeParse({ requestId: "r-1", outcome: "merged" }).success).toBe(
      false,
    );
    const long = "x".repeat(MAX_CLOSE_REASON_LENGTH + 1);
    expect(
      CloseTreeRequestSchema.safeParse({ requestId: "r-1", outcome: "abandoned", reason: long })
        .success,
    ).toBe(false);
  });

  it("answers with the closed record and the WIP commits", () => {
    const body = {
      rootId: "3",
      closed: { rootId: "3", outcome: "abandoned", reason: null, at: 1 },
      wipCommits: [{ threadId: "7", branch: "pi-canopy/x-000007", sha: "a".repeat(40) }],
      worktreeFailures: [],
    };
    expect(CloseTreeResponseSchema.parse(body)).toEqual(body);
  });

  it("names the busy threads in tree_busy", () => {
    const error = {
      error: {
        code: "tree_busy",
        message: "Stop what runs first.",
        liveThreads: [{ id: "7", rootId: "3", title: "Node", reason: "running" }],
      },
    };
    expect(ApiErrorSchema.parse(error)).toEqual(error);
  });

  it("stores what Close changed on the root HEAD", () => {
    const head = {
      kind: "head",
      title: "Login",
      rootId: "3",
      parentId: null,
      forkGroupId: null,
      anchorEntryId: null,
      brief: null,
      mode: "discuss",
      lifecycle: "active",
      archived: true,
      dependsOn: [],
      summary: null,
      dropReason: null,
      createdAt: 0,
      closed: {
        outcome: "done",
        reason: null,
        at: 1,
        requestId: "r-1",
        prior: {
          rootArchived: false,
          driver: { id: "9", archived: false, autoWake: null },
          tasks: [{ id: "t-1", closed: null, takenBy: "9" }],
          autoStart: ["7"],
        },
      },
    };
    expect(ThreadDocSchema.parse(head).closed).toEqual(head.closed);
  });

  it("requires archivedInTree on graph nodes", () => {
    expect(GraphNodeSchema.shape.archivedInTree.safeParse(true).success).toBe(true);
    expect(GraphNodeSchema.shape.archivedInTree.safeParse(undefined).success).toBe(false);
  });
});
