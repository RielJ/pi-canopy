import type { TrackerRow } from "@pi-canopy/shared/api/views";
import { THREAD_STATUS_PRECEDENCE } from "@pi-canopy/shared/threads/thread-status";
import { describe, expect, it } from "vitest";
import { CHAT_STATUS_ORDER, filterChatRows, sortChatRows, chatMeta } from "./chat-rows";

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

describe("sortChatRows", () => {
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
    expect(sortChatRows(rows, "status").map((r) => r.id)).toEqual(["c", "b", "a"]);
  });

  it("ranks every status kind once, in FR-12 order with settled last", () => {
    expect([...CHAT_STATUS_ORDER].toSorted()).toEqual([...THREAD_STATUS_PRECEDENCE].toSorted());
    const ranked = sortChatRows(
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
    expect(sortChatRows(rows, "activity").map((r) => r.id)).toEqual(["a", "c", "b"]);
    expect(sortChatRows(rows, "created").map((r) => r.id)).toEqual(["b", "c", "a"]);
  });
});

describe("filterChatRows", () => {
  const rows = [
    row("a", { title: "Pick a router", tags: ["web"] }),
    row("b", { title: "Auth", tags: ["server", "auth"], status: { kind: "done" } }),
    row("c", { title: "Docs", mode: "build" }),
  ];

  it("applies the W8 filter and the tag filter", () => {
    expect(filterChatRows(rows, { q: "ROUTER" }).map((r) => r.id)).toEqual(["a"]);
    expect(filterChatRows(rows, { tag: ["auth", "web"] }).map((r) => r.id)).toEqual(["a", "b"]);
    expect(filterChatRows(rows, { mode: ["build"] }).map((r) => r.id)).toEqual(["c"]);
    expect(filterChatRows(rows, { hideSettled: true }).map((r) => r.id)).toEqual(["a", "c"]);
  });
});

describe("chatMeta", () => {
  it("shows the root title only across roots, then the tags, message count and last activity", () => {
    const now = 10 * 60_000;
    const r = row("a", { tags: ["web", "ui"], messageCount: 12, lastActivityAt: now - 5 * 60_000 });
    expect(chatMeta(r, { showRoot: true, now })).toEqual([
      "Root one",
      "web",
      "ui",
      "12 messages",
      "5m",
    ]);
    expect(chatMeta(r, { showRoot: false, now })).toEqual(["web", "ui", "12 messages", "5m"]);
    expect(chatMeta({ ...r, messageCount: 1 }, { showRoot: false, now })[2]).toBe("1 message");
  });

  it("leaves the root title off a HEAD row, whose title already is the root's", () => {
    const head = row("r1", {
      kind: "head",
      rootTitle: "Root one",
      messageCount: 2,
      lastActivityAt: 0,
    });
    expect(chatMeta(head, { showRoot: true, now: 0 })).toEqual(["2 messages", "just now"]);
  });
});
