import type { TrackerRow } from "@pi-canopy/shared/api/views";
import { THREAD_STATUS_PRECEDENCE } from "@pi-canopy/shared/threads/thread-status";
import { describe, expect, it } from "vitest";
import {
  TRACKER_STATUS_ORDER,
  filterTrackerRows,
  sortTrackerRows,
  trackerMeta,
  trackerTags,
} from "./tracker-rows";

const row = (id: string, overrides: Partial<TrackerRow> = {}): TrackerRow => ({
  id,
  shortId: id.slice(0, 4),
  rootId: "r1",
  rootTitle: "Root one",
  title: `Thread ${id}`,
  parentId: "r1",
  kind: "fork",
  mode: "discuss",
  lifecycle: "active",
  archived: false,
  autoStart: false,
  messageCount: 0,
  status: { kind: "idle" },
  tags: [],
  waitsOn: [],
  lastActivityAt: 0,
  createdAt: 0,
  ...overrides,
});

describe("sortTrackerRows", () => {
  const rows = [
    row("a", { status: { kind: "done" }, lastActivityAt: 30, createdAt: 1 }),
    row("b", {
      status: { kind: "needs_you", cause: "ask_user" },
      lastActivityAt: 10,
      createdAt: 3,
    }),
    row("c", {
      status: { kind: "needs_you", cause: "ask_user" },
      lastActivityAt: 20,
      createdAt: 2,
    }),
  ];

  it("sorts active statuses first, settled last, then newest activity first", () => {
    expect(sortTrackerRows(rows, "status").map((r) => r.id)).toEqual(["c", "b", "a"]);
  });

  it("ranks every status kind once, in FR-12 order with settled last", () => {
    expect([...TRACKER_STATUS_ORDER].toSorted()).toEqual([...THREAD_STATUS_PRECEDENCE].toSorted());
    const ranked = sortTrackerRows(
      [
        row("arch", { status: { kind: "archived" } }),
        row("done", { status: { kind: "done" } }),
        row("redy", { status: { kind: "ready" } }),
        row("fail", { status: { kind: "failed", reason: "x" } }),
        row("bld1", { status: { kind: "building" } }),
        row("drop", { status: { kind: "dropped" } }),
      ],
      "status",
    );
    expect(ranked.map((r) => r.id)).toEqual(["bld1", "fail", "redy", "done", "drop", "arch"]);
  });

  it("sorts by last activity or by created, newest first", () => {
    expect(sortTrackerRows(rows, "activity").map((r) => r.id)).toEqual(["a", "c", "b"]);
    expect(sortTrackerRows(rows, "created").map((r) => r.id)).toEqual(["b", "c", "a"]);
  });
});

describe("filterTrackerRows", () => {
  const rows = [
    row("a", { title: "Pick a router", tags: ["web"] }),
    row("b", { title: "Auth", tags: ["server", "auth"], status: { kind: "done" } }),
    row("c", { title: "Docs", mode: "build" }),
  ];

  it("applies the W8 filter and the tag filter", () => {
    expect(filterTrackerRows(rows, { q: "ROUTER" }).map((r) => r.id)).toEqual(["a"]);
    expect(filterTrackerRows(rows, { tag: ["auth", "web"] }).map((r) => r.id)).toEqual(["a", "b"]);
    expect(filterTrackerRows(rows, { mode: ["build"] }).map((r) => r.id)).toEqual(["c"]);
    expect(filterTrackerRows(rows, { hideSettled: true }).map((r) => r.id)).toEqual(["a", "c"]);
  });
});

describe("trackerMeta and trackerTags", () => {
  it("shows the root title only across roots, then the tags", () => {
    const r = row("a", { tags: ["web", "ui"] });
    expect(trackerMeta(r, { showRoot: true })).toEqual(["Root one", "web", "ui"]);
    expect(trackerMeta(r, { showRoot: false })).toEqual(["web", "ui"]);
  });

  it("lists each tag once, sorted", () => {
    expect(trackerTags([{ tags: ["web", "auth"] }, { tags: ["web"] }, {}])).toEqual([
      "auth",
      "web",
    ]);
  });
});
