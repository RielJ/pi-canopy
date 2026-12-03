/** Chat-list rows: short ids, tags and auto-start (W11.1, FR-11a, FR-12a). */
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import { describe, expect, it } from "vitest";
import { fakeProjection, fakeThread } from "./testing";
import { chatListItem, closedTreeOf, listThreads } from "./views";

const global = () => defaultRunSettingsView();

describe("chat-list rows", () => {
  // Two roots whose ids share long prefixes across the root boundary.
  const projection = fakeProjection([
    fakeThread("100001", { kind: "head", rootId: "100001", parentId: null }),
    fakeThread("100002", { rootId: "100001", parentId: "100001", tags: ["api"] }),
    fakeThread("200001", { kind: "head", rootId: "200001", parentId: null }),
    fakeThread("100003", {
      rootId: "200001",
      parentId: "200001",
      suggestedTags: ["db"],
      autoStart: true,
    }),
    fakeThread("100004", { rootId: "200001", parentId: "200001", deletedAt: 1 }),
  ]);
  const rows = listThreads(projection, {}, global);
  const byId = new Map(rows.map((row) => [row.id, row]));

  it("gives every live thread a short id unique across all roots", () => {
    const short = Object.fromEntries(rows.map((row) => [row.id, row.shortId]));
    expect(short).toEqual({
      "100001": "100001",
      "100002": "100002",
      "100003": "100003",
      "200001": "2000",
    });
    expect(new Set(Object.values(short)).size).toBe(rows.length);
  });

  it("leaves deleted threads out of the short-id prefixes", () => {
    // 12346 is deleted, so 12345 needs only the minimum 4 characters.
    const only = fakeProjection([
      fakeThread("12345", { kind: "head", rootId: "12345", parentId: null }),
      fakeThread("12346", { rootId: "12345", deletedAt: 1 }),
    ]);
    expect(listThreads(only, {}, global).map((row) => row.shortId)).toEqual(["1234"]);
  });

  it("fills tags, suggested tags and auto-start with defaults for old rows", () => {
    expect(byId.get("100002")).toMatchObject({
      tags: ["api"],
      suggestedTags: [],
      autoStart: false,
    });
    expect(byId.get("100003")).toMatchObject({ tags: [], suggestedTags: ["db"], autoStart: true });
  });

  it("matches one row built alone", () => {
    const thread = projection.thread("100003");
    if (thread === undefined) throw new Error("missing thread");
    expect(chatListItem(projection, thread, global)).toEqual(byId.get("100003"));
  });
});

describe("driver progress with several drivers (FR-I12, F41)", () => {
  // An Improve root with three drivers: two on feature root 10, one on feature root 20.
  const threads = [
    fakeThread("1", {
      kind: "head",
      rootId: "1",
      parentId: null,
      system: "improve",
      projectId: "p",
    }),
    fakeThread("2", { kind: "side_quest", rootId: "1", parentId: "1", featureRootId: "10" }),
    fakeThread("3", { kind: "side_quest", rootId: "1", parentId: "1", featureRootId: "10" }),
    fakeThread("4", { kind: "side_quest", rootId: "1", parentId: "1", featureRootId: "20" }),
    fakeThread("10", { kind: "head", rootId: "10", parentId: null }),
    fakeThread("11", { rootId: "10", parentId: "10" }),
    fakeThread("12", { rootId: "10", parentId: "10" }),
    fakeThread("13", { rootId: "10", parentId: "10" }),
    fakeThread("14", { rootId: "10", parentId: "10", deletedAt: 1 }),
    fakeThread("20", { kind: "head", rootId: "20", parentId: null }),
    fakeThread("21", { rootId: "20", parentId: "20" }),
  ];
  const statuses = {
    "10": { kind: "done" },
    "11": { kind: "done" },
    "12": { kind: "needs_you", cause: "ask_user" },
    "21": { kind: "done" },
  } as const;

  it("counts each feature root's live nodes, HEAD excluded, on every driver row", () => {
    const rows = listThreads(fakeProjection(threads, statuses), {}, global);
    const progress = Object.fromEntries(rows.map((row) => [row.id, row.driver?.progress]));
    expect(progress).toMatchObject({
      "2": { done: 1, total: 3, needsYou: 1 },
      "3": { done: 1, total: 3, needsYou: 1 },
      "4": { done: 1, total: 1, needsYou: 0 },
    });
    expect(rows.filter((row) => row.driver !== undefined)).toHaveLength(3);
  });

  it("walks the threads once for progress, not once per driver", () => {
    const base = fakeProjection(threads, statuses);
    let walks = 0;
    const counting = {
      ...base,
      threads: () => {
        walks += 1;
        return base.threads();
      },
    };
    listThreads(counting, {}, global);
    // The list itself, the short ids and the progress index: 3 walks for 3 drivers.
    expect(walks).toBe(3);
  });
});

describe("a HEAD-led feature's status on its driver row (thread-structure FR-D1)", () => {
  const improve = fakeThread("1", {
    kind: "head",
    rootId: "1",
    parentId: null,
    system: "improve",
    projectId: "p",
  });
  const driver = fakeThread("2", {
    kind: "side_quest",
    rootId: "1",
    parentId: "1",
    featureRootId: "10",
  });
  const node = fakeThread("11", { rootId: "10", parentId: "10" });

  function statusOf(
    root: Parameters<typeof fakeThread>[1],
    statuses: Parameters<typeof fakeProjection>[1] = {},
  ) {
    const head = fakeThread("10", { kind: "head", rootId: "10", parentId: null, ...root });
    const rows = listThreads(fakeProjection([improve, driver, head, node], statuses), {}, global);
    return rows.find((row) => row.id === "2")?.driver?.featureStatus;
  }

  it("reads Running, Needs you, Done and Merged from the projection", () => {
    expect(statusOf({ lead: "head" })).toBe("running");
    expect(statusOf({ lead: "head" }, { "11": { kind: "needs_you", cause: "ask_user" } })).toBe(
      "needs_you",
    );
    expect(statusOf({ lead: "head", featureDone: { summary: "Shipped.", at: 1 } })).toBe("done");
    expect(
      statusOf({ lead: "head", featureDone: { summary: "Shipped.", at: 1 }, mergeState: "merged" }),
    ).toBe("merged");
  });

  it("is absent for a driver-led feature", () => {
    expect(statusOf({})).toBeUndefined();
  });
});

describe("a driver with several trees (multi-tree Grow FR-V1, §3.6)", () => {
  const improve = fakeThread("1", {
    kind: "head",
    rootId: "1",
    parentId: null,
    system: "improve",
    projectId: "p",
  });
  const driver = fakeThread("2", {
    kind: "side_quest",
    rootId: "1",
    parentId: "1",
    featureRootId: "10",
  });
  const closed = (at: number) => ({
    outcome: "abandoned" as const,
    reason: null,
    at,
    requestId: `r${at}`,
    prior: { rootArchived: false, driver: null, tasks: [], autoStart: [] },
  });
  const tree = (id: string, createdAt: number, extra: Parameters<typeof fakeThread>[1] = {}) =>
    fakeThread(id, {
      kind: "head",
      rootId: id,
      parentId: null,
      featureOf: "2",
      lead: "head",
      createdAt,
      ...extra,
    });

  function driverRow(trees: ReturnType<typeof fakeThread>[]) {
    const rows = listThreads(fakeProjection([improve, driver, ...trees]), {}, global);
    return rows.find((row) => row.id === "2")?.driver;
  }

  it("lists every live tree oldest first, with waiting and blocked trees named", () => {
    const row = driverRow([
      tree("30", 3, { waitsOn: ["10", "60"] }),
      tree("60", 5, { featureOf: "9", mergeState: "merged" }),
      tree("10", 1),
      tree("20", 2, { waitsOn: ["40"] }),
      tree("40", 0, { featureOf: "9", closed: closed(5) }),
      tree("50", 4, { deletedAt: 1 }),
    ]);
    const ids = (refs: readonly { rootId: string }[]) => refs.map((ref) => ref.rootId);
    expect(row?.trees?.map((t) => [t.rootId, t.status, ids(t.waitsOn)])).toEqual([
      ["10", "running", []],
      ["20", "blocked", ["40"]],
      ["30", "waiting", ["10"]],
    ]);
  });

  it("is closed only once every tree it launched is closed", () => {
    const first = tree("10", 1, { closed: closed(5) });
    const second = tree("20", 2);
    const openSecond = fakeProjection([improve, driver, first, second]);
    expect(closedTreeOf(openSecond, driver)).toBeUndefined();

    const both = fakeProjection([improve, driver, first, tree("20", 2, { closed: closed(7) })]);
    expect(closedTreeOf(both, driver)?.root.id).toBe("20");
  });
});
