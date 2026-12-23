import type { ChatRow } from "@pi-canopy/shared/threads/chat-list";
import type { SavedSessionView } from "@pi-canopy/shared/tree/saved-sessions";
import { describe, expect, it } from "vitest";
import {
  listedSaved,
  listedSessions,
  savedTitle,
  sessionMeta,
  validateAllSessionsSearch,
} from "../all-rows";

const row = (id: string, overrides: Partial<ChatRow> = {}): ChatRow => ({
  id,
  shortId: id,
  rootId: id,
  harness: "pi",
  title: `Session ${id}`,
  parentId: null,
  kind: "head",
  mode: "discuss",
  lifecycle: "active",
  archived: false,
  messageCount: 0,
  status: { kind: "idle" },
  tags: [],
  lastActivityAt: 0,
  ...overrides,
});
const agent = (id: string, rootId: string, overrides: Partial<ChatRow> = {}): ChatRow =>
  row(id, { rootId, parentId: rootId, kind: "fork", ...overrides });

const list = (
  threads: readonly ChatRow[],
  { q, archived = false }: { q?: string; archived?: boolean } = {},
) => listedSessions(threads, { q, archived, hiddenRootId: "improve" });
const ids = (...args: Parameters<typeof list>) => list(...args).map(({ thread }) => thread.id);

describe("listedSessions", () => {
  const threads = [
    row("web", { title: "Web shell", lastActivityAt: 10 }),
    agent("router", "web", { title: "Pick a router", lastActivityAt: 90, lifecycle: "completed" }),
    agent("auth", "web", { title: "Cookies" }),
    row("docs", { title: "Docs", lastActivityAt: 50 }),
    row("improve", { lastActivityAt: 99 }),
    agent("driver", "improve", { title: "Driver" }),
  ];

  it("has one row per session, by the newest activity of the session or its agents", () => {
    expect(ids(threads)).toEqual(["web", "docs"]);
    expect(list(threads)[0]).toMatchObject({ agentCount: 2, doneCount: 1, lastActivityAt: 90 });
  });

  it("finds a session by its own title or by an agent's, and counts all its agents", () => {
    expect(ids(threads, { q: "DOCS" })).toEqual(["docs"]);
    expect(ids(threads, { q: "router pick" })).toEqual(["web"]);
    expect(list(threads, { q: "router" })[0]?.agentCount).toBe(2);
    expect(ids(threads, { q: "driver" })).toEqual([]);
  });

  it("shows the most urgent status of the session and its agents, its own on a tie (SE-5)", () => {
    const needsYou = { kind: "needs_you", cause: "ask_user" } as const;
    const shown = (own: ChatRow["status"], below: ChatRow["status"]) =>
      list([row("s", { status: own }), agent("a", "s", { status: below })])[0]?.shown.id;
    expect(shown({ kind: "building" }, needsYou)).toBe("a");
    expect(shown(needsYou, { kind: "building" })).toBe("s");
    expect(shown({ kind: "idle" }, { kind: "idle" })).toBe("s");
  });

  it("lists a put-away tree as its top row, and an agent archived on its own", () => {
    const above = { id: "old", title: "Old" };
    const putAway = [
      row("old", { archived: true, lastActivityAt: 5 }),
      agent("old-1", "old", { archivedAncestor: above }),
      // Archived itself under an archived top: still one row.
      agent("old-2", "old", { archived: true, archivedAncestor: above }),
      agent("old-3", "old", { archivedAncestor: { id: "old-2", title: "" } }),
      row("open"),
      agent("solo", "open", { archived: true, lastActivityAt: 1 }),
    ];
    expect(ids(putAway, { archived: true })).toEqual(["old", "solo"]);
    expect(list(putAway, { archived: true })[0]?.agentCount).toBe(3);
    expect(list(putAway)).toMatchObject([{ thread: { id: "open" }, agentCount: 0 }]);
  });
});

describe("sessionMeta", () => {
  it("says how many agents are done only when there are agents", () => {
    const now = 10 * 60_000;
    const thread = row("a", { messageCount: 1 });
    const session = {
      thread,
      shown: thread,
      agentCount: 0,
      doneCount: 0,
      lastActivityAt: now - 5 * 60_000,
    };
    expect(sessionMeta(session, now)).toEqual(["1 message", "5m"]);
    expect(sessionMeta({ ...session, agentCount: 3, doneCount: 2 }, now)[0]).toBe("2 done");
  });
});

describe("listedSaved", () => {
  const saved = (savedId: string, overrides: Partial<SavedSessionView> = {}): SavedSessionView => ({
    savedId,
    firstMessage: "Fix the login",
    messageCount: 2,
    modifiedAt: 0,
    isBusy: false,
    ...overrides,
  });

  it("leaves out the ones that are a session already, and searches the shown title", () => {
    const all = [saved("a"), saved("b", { name: "Release" }), saved("c", { threadId: "t" })];
    expect(listedSaved(all, undefined).map((s) => s.savedId)).toEqual(["a", "b"]);
    expect(listedSaved(all, "LOGIN fix").map((s) => s.savedId)).toEqual(["a"]);
  });

  it("names an unnamed session by its first message, and an empty one plainly", () => {
    expect(savedTitle(saved("a"))).toBe("Fix the login");
    expect(savedTitle(saved("a", { firstMessage: "  " }))).toBe("Empty session");
  });
});

describe("validateAllSessionsSearch", () => {
  it("keeps q and archived, and ignores the params of old Chats links", () => {
    expect(
      validateAllSessionsSearch({ q: "x", archived: "true", root: "r1", sort: "status" }),
    ).toEqual({ q: "x", archived: true });
    expect(validateAllSessionsSearch({ archived: "nope" })).toEqual({
      q: undefined,
      archived: undefined,
    });
  });
});
