import type { TrackerRow } from "@pi-canopy/shared/api/views";
import { describe, expect, it } from "vitest";
import {
  branchProgress,
  chatListRows,
  chatMeta,
  chatsNeedsYouCount,
  foldedCounts,
  validateChatsSearch,
} from "../chat-rows";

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

describe("chatListRows", () => {
  const rows = [
    row("a", { title: "Pick a router", lastActivityAt: 10 }),
    row("b", { title: "Auth", lastActivityAt: 30 }),
    row("c", { title: "Old", archived: true, lastActivityAt: 40 }),
    row("drv", { rootId: "improve", parentId: "improve", lastActivityAt: 50 }),
  ];
  const ids = (q: string | undefined, archived: boolean) =>
    chatListRows(rows, { q, archived, improveRootId: "improve" }).map((r) => r.id);

  it("lists graph threads newest first and leaves out Improve drivers (FR-C1, C3)", () => {
    expect(ids(undefined, false)).toEqual(["b", "a"]);
  });

  it("searches titles and shows archived threads only behind the toggle (FR-C4)", () => {
    expect(ids("ROUTER", false)).toEqual(["a"]);
    expect(ids(undefined, true)).toEqual(["c"]);
  });

  it("folds a put-away tree into its top archived row in the Archived view", () => {
    const root = { id: "t", title: "Top" };
    const tree = [
      row("t", { kind: "head", rootId: "t", parentId: null, archived: true, lastActivityAt: 5 }),
      row("t1", { rootId: "t", parentId: "t", archivedAncestor: root, lastActivityAt: 90 }),
      // Archived itself, but under the archived top: it folds too.
      row("t2", { rootId: "t", parentId: "t1", archived: true, archivedAncestor: root }),
      row("t3", { rootId: "t", parentId: "t2", archivedAncestor: { id: "t2", title: "" } }),
      row("solo", { archived: true, lastActivityAt: 1 }),
    ];
    const listed = chatListRows(tree, { q: undefined, archived: true, improveRootId: null });
    expect(listed.map((r) => r.id)).toEqual(["t", "solo"]);
    expect(Object.fromEntries(foldedCounts(tree))).toEqual({ t: 3 });
    expect(chatListRows(tree, { q: undefined, archived: false, improveRootId: null })).toEqual([]);
  });
});

describe("branchProgress", () => {
  it("counts each HEAD's settled branches out of all of them", () => {
    const progress = branchProgress([
      row("r1", { kind: "head", parentId: null }),
      row("f1", { lifecycle: "completed" }),
      row("f2", { lifecycle: "dropped" }),
      row("f3"),
      row("f4", { parentId: "f3" }),
      row("r2", { rootId: "r2", kind: "head", parentId: null }),
    ]);
    expect(progress.get("r1")).toEqual({ settled: 2, total: 3 });
    expect(progress.has("r2")).toBe(false);
    expect(progress.has("f3")).toBe(false);
  });
});

describe("chatMeta", () => {
  it("counts the threads folded under an archived tree's row", () => {
    const meta = (folded: number) =>
      chatMeta({ messageCount: 1, lastActivityAt: 0 }, { branches: undefined, now: 0, folded });
    expect(meta(1)).toContain("+1 thread");
    expect(meta(4)).toContain("+4 threads");
    expect(meta(0).some((part) => part.startsWith("+"))).toBe(false);
  });

  it("shows the message count, n/m branches for a HEAD, and the last activity", () => {
    const now = 10 * 60_000;
    const r = row("a", { messageCount: 12, lastActivityAt: now - 5 * 60_000 });
    expect(chatMeta(r, { branches: undefined, now })).toEqual(["12 messages", "5m"]);
    expect(chatMeta(r, { branches: { settled: 1, total: 3 }, now })).toEqual([
      "12 messages",
      "1/3 branches",
      "5m",
    ]);
    expect(chatMeta({ ...r, messageCount: 1 }, { branches: undefined, now })[0]).toBe("1 message");
  });
});

describe("validateChatsSearch", () => {
  it("keeps q and archived, and ignores the old root, sort and filter params", () => {
    expect(
      validateChatsSearch({ q: "x", archived: "true", root: "r1", sort: "status", status: "done" }),
    ).toEqual({ q: "x", archived: true });
    expect(validateChatsSearch({ archived: "nope" })).toEqual({
      q: undefined,
      archived: undefined,
    });
  });
});

describe("chatsNeedsYouCount", () => {
  const NEEDS = { kind: "needs_you", cause: "ask_user" } as const;
  it("counts only the needs-you rows Chats lists: not Improve's, archived, or under an archived or closed root", () => {
    const rows = [
      row("a", { status: NEEDS }),
      row("b"),
      row("drv", { rootId: "improve", parentId: "improve", status: NEEDS }),
      row("archived", { archived: true, status: NEEDS }),
      row("closed-node", {
        status: NEEDS,
        archivedAncestor: { id: "r1", title: "Root one" },
        closed: { rootId: "r1", outcome: "done", reason: null, at: 0 },
      }),
    ];
    expect(chatsNeedsYouCount(rows, "improve")).toBe(1);
    // The same filter as the page's rows.
    const listed = chatListRows(rows, { q: undefined, archived: false, improveRootId: "improve" });
    expect(listed.filter((r) => r.status.kind === "needs_you").map((r) => r.id)).toEqual(["a"]);
  });
});
