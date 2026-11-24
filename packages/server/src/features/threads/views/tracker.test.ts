import { describe, expect, it } from "vitest";
import { fakeProjection, fakeThread } from "./testing";
import { listTracker } from "./tracker";

describe("listTracker (W11.1)", () => {
  const root = fakeThread("10001", {
    kind: "head",
    title: "Root",
    rootId: "10001",
    parentId: null,
  });
  const other = fakeThread("20001", {
    kind: "head",
    title: "Other",
    rootId: "20001",
    parentId: null,
  });

  it("sorts by status rank, then newest activity", () => {
    const threads = [
      root,
      fakeThread("10002", { rootId: "10001" }, { lastActivityAt: 5 }),
      fakeThread("10003", { rootId: "10001" }, { lastActivityAt: 9 }),
      fakeThread("10004", { rootId: "10001" }, { lastActivityAt: 1 }),
      fakeThread("10005", { rootId: "10001" }, { lastActivityAt: 2 }),
    ];
    const projection = fakeProjection(threads, {
      "10004": { kind: "building" },
      "10005": { kind: "ready" },
    });
    expect(listTracker(projection, {}).map((row) => row.id)).toEqual([
      "10004", // building
      "10005", // ready
      "10003", // idle, activity 9
      "10002", // idle, activity 5
      "10001", // idle, activity 0
    ]);
  });

  it("lists short ids of dependencies that are not Done, skipping dropped and deleted ones", () => {
    const threads = [
      root,
      fakeThread("10002", { rootId: "10001", lifecycle: "completed" }),
      fakeThread("10003", { rootId: "10001", lifecycle: "dropped" }),
      fakeThread("10004", { rootId: "10001", deletedAt: 1 }),
      fakeThread("10005", { rootId: "10001", lifecycle: "draft" }),
      fakeThread("10006", { rootId: "10001" }),
      fakeThread("10007", {
        rootId: "10001",
        dependsOn: ["10006", "10002", "10003", "10004", "10005"],
      }),
    ];
    const rows = listTracker(fakeProjection(threads), {});
    expect(rows.find((row) => row.id === "10007")?.waitsOn).toEqual(["10006", "10005"]);
    expect(rows.find((row) => row.id === "10004")).toBeUndefined();
  });

  it("filters by root, hides archived subtrees unless asked, and carries root title and tags", () => {
    const threads = [
      root,
      fakeThread("10002", { rootId: "10001", archived: true }),
      fakeThread("10003", { rootId: "10001", parentId: "10002", tags: ["api"] }),
      other,
    ];
    const projection = fakeProjection(threads);
    expect(listTracker(projection, { rootId: "10001" }).map((row) => row.id)).toEqual(["10001"]);
    const all = listTracker(projection, { rootId: "10001", archived: true });
    expect(all.map((row) => row.id).toSorted()).toEqual(["10001", "10002", "10003"]);
    expect(all.find((row) => row.id === "10003")).toMatchObject({
      rootTitle: "Root",
      tags: ["api"],
      autoStart: false,
    });
    expect(listTracker(projection, {}).map((row) => row.id)).toEqual(["20001", "10001"]);
  });
});
