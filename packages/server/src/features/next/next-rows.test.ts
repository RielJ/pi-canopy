import { fakeProjection, fakeThread } from "@/features/threads/views/testing";
import { type Plan, PlanSchema } from "@pi-canopy/shared/threads/plan";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { describe, expect, it } from "vitest";
import { buildNextRows, firstLine, MAX_META_LENGTH, type NextProjection } from "./next-rows";

type Fixture = {
  id: string;
  status: ThreadStatus;
  lastActivityAt: number;
  doc?: Partial<ThreadDoc>;
};

function projectionOf(fixtures: readonly Fixture[]): NextProjection {
  return fakeProjection(
    fixtures.map((fixture) =>
      fakeThread(
        fixture.id,
        { title: "A thread", rootId: "100", parentId: "100", ...fixture.doc },
        { messageCount: 0, lastActivityAt: fixture.lastActivityAt },
      ),
    ),
    Object.fromEntries(fixtures.map((fixture) => [fixture.id, fixture.status])),
  );
}

const BRANCH = {
  key: "b1",
  title: "One",
  brief: "Do one",
  mode: "discuss",
  dependsOn: [],
  tags: [],
};

function plan(overrides: {
  id: string;
  threadId: string;
  state?: string;
  branchCount?: number;
}): Plan {
  const count = overrides.branchCount ?? 2;
  return PlanSchema.parse({
    id: overrides.id,
    threadId: overrides.threadId,
    toolCallId: `call-${overrides.id}`,
    taskId: `task-${overrides.id}`,
    branches: Array.from({ length: count }, (_, i) => ({ ...BRANCH, key: `b${i + 1}` })),
    createdAt: 0,
    updatedAt: 0,
    state: overrides.state ?? "pending",
  });
}

const NO_PLANS = { all: () => [] };

describe("buildNextRows", () => {
  it("puts needs-you rows first with the given meta, falling back to empty", () => {
    const projection = projectionOf([
      { id: "201", status: { kind: "needs_you", cause: "ask_user" }, lastActivityAt: 5 },
      { id: "202", status: { kind: "needs_you", cause: "turn_finished" }, lastActivityAt: 6 },
    ]);
    const rows = buildNextRows(projection, NO_PLANS, {
      needsYouMeta: (id) => (id === "201" ? "Which database?" : undefined),
    });
    expect(rows.map((row) => [row.group, row.threadId, row.meta])).toEqual([
      ["needs-you", "201", "Which database?"],
      ["needs-you", "202", ""],
    ]);
  });

  it("gives failed rows the first line of the reason", () => {
    const projection = projectionOf([
      {
        id: "201",
        status: { kind: "failed", reason: "\nrate limited\nretry later" },
        lastActivityAt: 1,
      },
    ]);
    const [row] = buildNextRows(projection, NO_PLANS);
    expect(row).toMatchObject({ group: "failed", meta: "rate limited", title: "A thread" });
  });

  it("names the dependency that moved on behind-dep rows", () => {
    const projection = projectionOf([
      {
        id: "201",
        status: { kind: "behind_dep" },
        lastActivityAt: 1,
        doc: {
          mode: "build",
          dependsOn: ["301", "302", "303"],
          build: { branch: "b", worktree: "/w", startSha: "aaa" },
        },
      },
      // Head equals the start point: not moved.
      {
        id: "301",
        status: { kind: "idle" },
        lastActivityAt: 9,
        doc: {
          title: "Same",
          build: { branch: "c", worktree: "/c", startSha: "x", headSha: "aaa" },
        },
      },
      {
        id: "302",
        status: { kind: "done" },
        lastActivityAt: 7,
        doc: {
          title: "Schema",
          lifecycle: "completed",
          build: { branch: "d", worktree: "/d", startSha: "x", headSha: "bbb" },
        },
      },
      {
        id: "303",
        status: { kind: "idle" },
        lastActivityAt: 3,
        doc: {
          title: "Older",
          build: { branch: "e", worktree: "/e", startSha: "x", headSha: "ccc" },
        },
      },
    ]);
    const [row] = buildNextRows(projection, NO_PLANS);
    expect(row).toMatchObject({
      group: "behind-dep",
      threadId: "201",
      meta: "Schema",
      dependency: { id: "302", shortId: "302", title: "Schema" },
    });
  });

  it("lists one row per pending plan with the branch count", () => {
    const projection = projectionOf([{ id: "201", status: { kind: "idle" }, lastActivityAt: 4 }]);
    const plans = {
      all: () => [
        plan({ id: "p1", threadId: "201" }),
        plan({ id: "p2", threadId: "201", state: "discarded" }),
        plan({ id: "p3", threadId: "201", branchCount: 1 }),
        // A plan of an unknown thread is left out.
        plan({ id: "p4", threadId: "999" }),
      ],
    };
    const rows = buildNextRows(projection, plans);
    expect(rows).toEqual([
      expect.objectContaining({
        group: "plan",
        threadId: "201",
        planId: "p1",
        toolCallId: "call-p1",
        branchCount: 2,
        meta: "Plan: 2 branches",
      }),
      expect.objectContaining({
        group: "plan",
        planId: "p3",
        branchCount: 1,
        meta: "Plan: 1 branch",
      }),
    ]);
  });

  it("leaves out ready threads with autoStart and uses the brief's first line", () => {
    const projection = projectionOf([
      {
        id: "201",
        status: { kind: "ready" },
        lastActivityAt: 1,
        doc: { brief: "Add tests\nmore" },
      },
      { id: "202", status: { kind: "ready" }, lastActivityAt: 2, doc: { autoStart: true } },
      { id: "203", status: { kind: "ready" }, lastActivityAt: 3 },
    ]);
    const rows = buildNextRows(projection, NO_PLANS);
    expect(rows.map((row) => [row.group, row.threadId, row.meta])).toEqual([
      ["ready", "201", "Add tests"],
      ["ready", "203", ""],
    ]);
  });

  it("notes a fresh branch that replaced a dropped waiter until it is Done (FR-R4)", () => {
    const projection = projectionOf([
      {
        id: "201",
        status: { kind: "dropped" },
        lastActivityAt: 1,
        doc: { title: "Waiter", lifecycle: "dropped", replacedBy: "202" },
      },
      {
        id: "202",
        status: { kind: "building" },
        lastActivityAt: 2,
        doc: { title: "Waiter", replaces: "201" },
      },
      {
        id: "203",
        status: { kind: "done" },
        lastActivityAt: 3,
        doc: { lifecycle: "completed", replaces: "201" },
      },
    ]);
    const rows = buildNextRows(projection, NO_PLANS);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      group: "replaced",
      threadId: "202",
      meta: "Replaces Waiter: merging a fix into it conflicted",
      replaced: { id: "201", title: "Waiter" },
    });
  });

  it("orders groups as W11.2 and oldest first within a group", () => {
    const projection = projectionOf([
      { id: "201", status: { kind: "ready" }, lastActivityAt: 1 },
      { id: "202", status: { kind: "failed", reason: "x" }, lastActivityAt: 9 },
      { id: "203", status: { kind: "failed", reason: "y" }, lastActivityAt: 2 },
      { id: "204", status: { kind: "needs_you", cause: "ask_user" }, lastActivityAt: 50 },
      { id: "205", status: { kind: "idle" }, lastActivityAt: 0 },
      { id: "206", status: { kind: "building" }, lastActivityAt: 0 },
    ]);
    const rows = buildNextRows(projection, { all: () => [plan({ id: "p1", threadId: "205" })] });
    expect(rows.map((row) => `${row.group}:${row.threadId}`)).toEqual([
      "needs-you:204",
      "failed:203",
      "failed:202",
      "plan:205",
      "ready:201",
    ]);
  });

  it("filters by root, and drops deleted threads and archived plan threads", () => {
    const projection = projectionOf([
      { id: "201", status: { kind: "ready" }, lastActivityAt: 1 },
      { id: "202", status: { kind: "ready" }, lastActivityAt: 2, doc: { rootId: "500" } },
      { id: "203", status: { kind: "ready" }, lastActivityAt: 3, doc: { deletedAt: 10 } },
      { id: "204", status: { kind: "archived" }, lastActivityAt: 4, doc: { archived: true } },
    ]);
    const plans = {
      all: () => [plan({ id: "p1", threadId: "204" }), plan({ id: "p2", threadId: "202" })],
    };
    expect(buildNextRows(projection, plans, { rootId: "100" }).map((row) => row.threadId)).toEqual([
      "201",
    ]);
    expect(buildNextRows(projection, plans, { rootId: "500" }).map((row) => row.threadId)).toEqual([
      "202",
      "202",
    ]);
    expect(buildNextRows(projection, plans).map((row) => row.threadId)).toEqual([
      "202",
      "201",
      "202",
    ]);
  });

  it("drops threads and plans under an archived ancestor", () => {
    const projection = projectionOf([
      { id: "301", status: { kind: "archived" }, lastActivityAt: 1, doc: { archived: true } },
      {
        id: "302",
        status: { kind: "failed", reason: "boom" },
        lastActivityAt: 2,
        doc: { parentId: "301" },
      },
      { id: "303", status: { kind: "ready" }, lastActivityAt: 3, doc: { parentId: "302" } },
      { id: "304", status: { kind: "ready" }, lastActivityAt: 4 },
    ]);
    const plans = { all: () => [plan({ id: "p1", threadId: "303" })] };
    expect(buildNextRows(projection, plans).map((row) => row.threadId)).toEqual(["304"]);
  });

  it("gives short ids over every live thread", () => {
    const projection = projectionOf([
      { id: "12345", status: { kind: "ready" }, lastActivityAt: 1 },
      { id: "12346", status: { kind: "idle" }, lastActivityAt: 1 },
      { id: "98765", status: { kind: "ready" }, lastActivityAt: 2, doc: { rootId: "x" } },
    ]);
    const rows = buildNextRows(projection, NO_PLANS);
    expect(rows.map((row) => row.shortId)).toEqual(["12345", "9876"]);
  });
});

describe("firstLine", () => {
  it("takes the first non-blank line, trimmed and capped", () => {
    expect(firstLine("  \n  hello  \nworld")).toBe("hello");
    expect(firstLine("")).toBe("");
    const long = firstLine("x".repeat(MAX_META_LENGTH + 10));
    expect(long).toHaveLength(MAX_META_LENGTH);
    expect(long.endsWith("…")).toBe(true);
  });
});
