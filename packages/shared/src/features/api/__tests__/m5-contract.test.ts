import { describe, expect, it } from "vitest";
import {
  AcceptTagRequestSchema,
  ApiErrorSchema,
  DismissTagRequestSchema,
  LaunchPlanRequestSchema,
  NextQuerySchema,
  PatchThreadRequestSchema,
  StartThreadRequestSchema,
  TrackerQuerySchema,
  UpdatePlanRequestSchema,
} from "../endpoints";
import {
  ChatListItemSchema,
  GraphNodeSchema,
  NextRowSchema,
  PlanViewSchema,
  TrackerRowSchema,
  sortNextRows,
  type NextRow,
} from "../views";

const branch = {
  key: "b1",
  title: "A",
  brief: "Do A",
  mode: "build",
  dependsOn: [],
  tags: [],
  owns: ["a"],
};

const planBase = {
  id: "p1",
  threadId: "t1",
  toolCallId: "call-1",
  createdAt: 1,
  updatedAt: 2,
};

const trackerRow = {
  id: "t1abcdef",
  shortId: "t1ab",
  rootId: "r1",
  rootTitle: "Repo",
  parentId: null,
  kind: "head",
  title: "Root",
  mode: "discuss",
  lifecycle: "active",
  archived: false,
  status: { kind: "idle" },
  tags: ["ui"],
  waitsOn: ["t2cd"],
  autoStart: false,
  messageCount: 3,
  createdAt: 1,
  lastActivityAt: 2,
};

const nextBase = {
  threadId: "t1",
  shortId: "t1ab",
  rootId: "r1",
  title: "T",
  lastActivityAt: 1,
  meta: "",
};

describe("ChatListItem and GraphNode M5 fields", () => {
  const item = {
    id: "t1",
    rootId: "r1",
    parentId: null,
    kind: "head",
    title: "T",
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    messageCount: 0,
    status: { kind: "idle" },
    dependsOn: [],
    pulledFrom: [],
    settings: {
      model: null,
      thinkingLevel: "medium",
      needsYouMode: "ask_user",
      buildExecution: "queued",
      autoComplete: false,
      extraInstructions: null,
    },
    lastActivityAt: 1,
  };

  it("parses rows without them (pre-M5 server)", () => {
    expect(ChatListItemSchema.safeParse(item).success).toBe(true);
  });

  it("parses shortId, tags, suggestedTags and autoStart", () => {
    const row = { ...item, shortId: "t1ab", tags: ["ui"], suggestedTags: ["api"], autoStart: true };
    expect(ChatListItemSchema.parse(row)).toMatchObject({ shortId: "t1ab", autoStart: true });
  });

  it("rejects an invalid tag", () => {
    expect(ChatListItemSchema.safeParse({ ...item, tags: ["Not A Tag"] }).success).toBe(false);
  });

  it("parses graph node tags and shortId, and rejects bad tags", () => {
    const node = {
      id: "t1",
      rootId: "r1",
      parentId: null,
      forkGroupId: null,
      kind: "head",
      label: "HEAD",
      title: "Root",
      mode: "discuss",
      lifecycle: "active",
      archived: false,
      archivedInTree: false,
      status: { kind: "idle" },
      modelShortName: null,
      unblocks: 0,
      lastActivityAt: 1,
    };
    expect(GraphNodeSchema.safeParse({ ...node, shortId: "t1ab", tags: ["ui"] }).success).toBe(
      true,
    );
    expect(GraphNodeSchema.safeParse({ ...node, tags: ["UI"] }).success).toBe(false);
  });
});

describe("TrackerRowSchema", () => {
  it("parses a row", () => {
    expect(TrackerRowSchema.parse(trackerRow).waitsOn).toEqual(["t2cd"]);
  });

  it("requires shortId, tags and waitsOn", () => {
    for (const key of ["shortId", "tags", "waitsOn", "rootTitle"] as const) {
      const { [key]: _omitted, ...rest } = trackerRow;
      expect(TrackerRowSchema.safeParse(rest).success).toBe(false);
    }
  });
});

describe("NextRowSchema", () => {
  it("parses each group", () => {
    const rows = [
      { ...nextBase, group: "needs-you", meta: "Which DB?" },
      { ...nextBase, group: "failed", meta: "provider error" },
      {
        ...nextBase,
        group: "behind-dep",
        meta: "t2cd got new commits",
        dependency: { id: "t2", shortId: "t2cd", title: "Dep" },
      },
      {
        ...nextBase,
        group: "plan",
        meta: "Plan: 2 branches",
        planId: "p1",
        toolCallId: "c1",
        branchCount: 2,
      },
      { ...nextBase, group: "ready" },
    ];
    for (const row of rows) expect(NextRowSchema.safeParse(row).success).toBe(true);
  });

  it("rejects an unknown group and a plan row without its plan fields", () => {
    expect(NextRowSchema.safeParse({ ...nextBase, group: "blocked" }).success).toBe(false);
    expect(NextRowSchema.safeParse({ ...nextBase, group: "plan" }).success).toBe(false);
    expect(NextRowSchema.safeParse({ ...nextBase, group: "behind-dep" }).success).toBe(false);
  });

  it("sorts by group order, then oldest first", () => {
    const row = (group: "ready" | "needs-you" | "failed", lastActivityAt: number): NextRow => ({
      ...nextBase,
      group,
      lastActivityAt,
    });
    const sorted = sortNextRows([
      row("ready", 1),
      row("failed", 5),
      row("needs-you", 9),
      row("needs-you", 3),
    ]);
    expect(sorted.map((r) => `${r.group}@${r.lastActivityAt}`)).toEqual([
      "needs-you@3",
      "needs-you@9",
      "failed@5",
      "ready@1",
    ]);
  });
});

describe("PlanViewSchema", () => {
  it("parses pending and discarded plans", () => {
    for (const state of ["pending", "discarded"]) {
      expect(PlanViewSchema.safeParse({ ...planBase, state, branches: [branch] }).success).toBe(
        true,
      );
    }
  });

  it("parses thread dependencies, including a deleted thread", () => {
    const deps = [
      { kind: "branch", key: "b0" },
      { kind: "thread", threadId: "t9", shortId: "t9xy", title: "Dep" },
      { kind: "thread", threadId: "t8", shortId: null, title: null },
    ];
    const plan = { ...planBase, state: "pending", branches: [{ ...branch, dependsOn: deps }] };
    expect(PlanViewSchema.safeParse(plan).success).toBe(true);
  });

  it("requires the live thread on launched branches", () => {
    const thread = { id: "t5", rootId: "t0", shortId: "t5ab", status: { kind: "ready" } };
    expect(
      PlanViewSchema.safeParse({
        ...planBase,
        state: "launched",
        branches: [{ ...branch, thread }],
      }).success,
    ).toBe(true);
    expect(
      PlanViewSchema.safeParse({ ...planBase, state: "launched", branches: [branch] }).success,
    ).toBe(false);
    expect(
      PlanViewSchema.safeParse({
        ...planBase,
        state: "launched",
        branches: [{ ...branch, thread: null }],
      }).success,
    ).toBe(true);
  });

  it("rejects an unknown state", () => {
    expect(PlanViewSchema.safeParse({ ...planBase, state: "open", branches: [] }).success).toBe(
      false,
    );
  });
});

describe("M5 request schemas", () => {
  it("normalises tags on PATCH and accepts tags as the only field", () => {
    const body = PatchThreadRequestSchema.parse({
      requestId: "r",
      tags: [" UI ", "ui", "Big Win"],
    });
    expect(body.tags).toEqual(["ui", "big-win"]);
  });

  it("rejects more than 8 tags and an invalid tag on PATCH", () => {
    const many = Array.from({ length: 9 }, (_, i) => `t${i}`);
    expect(PatchThreadRequestSchema.safeParse({ requestId: "r", tags: many }).success).toBe(false);
    expect(PatchThreadRequestSchema.safeParse({ requestId: "r", tags: ["-x"] }).success).toBe(
      false,
    );
  });

  it("normalises the accepted or dismissed tag", () => {
    expect(AcceptTagRequestSchema.parse({ requestId: "r", tag: " API " }).tag).toBe("api");
    expect(DismissTagRequestSchema.parse({ requestId: "r", tag: "Big Win" }).tag).toBe("big-win");
    expect(AcceptTagRequestSchema.safeParse({ requestId: "r", tag: "!" }).success).toBe(false);
    expect(DismissTagRequestSchema.safeParse({ requestId: "r" }).success).toBe(false);
  });

  it("validates plan edits like the stored plan", () => {
    expect(UpdatePlanRequestSchema.safeParse({ requestId: "r", branches: [branch] }).success).toBe(
      true,
    );
    expect(UpdatePlanRequestSchema.safeParse({ requestId: "r", branches: [] }).success).toBe(false);
    const cycle = [
      { ...branch, key: "a", dependsOn: [{ kind: "branch", key: "b" }] },
      { ...branch, key: "b", dependsOn: [{ kind: "branch", key: "a" }] },
    ];
    expect(UpdatePlanRequestSchema.safeParse({ requestId: "r", branches: cycle }).success).toBe(
      false,
    );
  });

  it("needs a requestId on launch and start", () => {
    expect(LaunchPlanRequestSchema.safeParse({}).success).toBe(false);
    expect(StartThreadRequestSchema.safeParse({ requestId: "r" }).success).toBe(true);
  });

  it("parses tracker and next queries", () => {
    expect(TrackerQuerySchema.parse({ rootId: "r1", archived: "true" })).toEqual({
      rootId: "r1",
      archived: true,
    });
    expect(NextQuerySchema.parse({})).toEqual({});
    expect(NextQuerySchema.safeParse({ rootId: "" }).success).toBe(false);
  });

  it("has the plan_launched error code", () => {
    const body = { error: { code: "plan_launched", message: "Plan already launched" } };
    expect(ApiErrorSchema.safeParse(body).success).toBe(true);
  });
});
