import type { ChatRow } from "@pi-canopy/shared/threads/chat-list";
import { describe, expect, it } from "vitest";
import { type Shell, ShellSchema } from "@pi-canopy/shared/shells/shell";
import {
  neighboursOf,
  sessionGroups,
  type FoldChoices,
  type ListRow,
  type SessionGroup,
} from "../session-rows";

const thread = (id: string, overrides: Partial<ChatRow> = {}): ChatRow => ({
  id,
  shortId: id,
  rootId: "web",
  harness: "pi",
  title: id,
  parentId: "web",
  kind: "fork",
  mode: "discuss",
  lifecycle: "active",
  archived: false,
  messageCount: 0,
  status: { kind: "idle" },
  tags: [],
  lastActivityAt: 0,
  ...overrides,
});
const session = (id: string, overrides: Partial<ChatRow> = {}) =>
  thread(id, { rootId: id, parentId: null, kind: "head", ...overrides });

const NEEDS = { kind: "needs_you", cause: "ask_user" } as const;

/** web > [a-router > a1-cookies, b-mock, c-list], and `quick` alone. */
const PROJECT = [
  session("quick", { lastActivityAt: 5 }),
  session("web", { lastActivityAt: 1 }),
  thread("c-list", { status: { kind: "waiting_on_sibling" } }),
  thread("a-router", { status: { kind: "building" } }),
  thread("a1-cookies", { parentId: "a-router", status: NEEDS, lastActivityAt: 9 }),
  thread("b-mock", { lifecycle: "completed", status: { kind: "done" } }),
];

function groups(
  threads: readonly ChatRow[],
  {
    currentId,
    folds = new Map(),
    shells,
  }: { currentId?: string; folds?: FoldChoices; shells?: readonly Shell[] } = {},
) {
  return sessionGroups(threads, { currentId, folds, shells });
}

const shell = (id: string, threadId: string | null): Shell =>
  ShellSchema.parse({
    id,
    projectId: "p",
    threadId,
    title: null,
    program: "zsh",
    folder: "/repo",
    state: { kind: "idle" },
    endsWith: [],
    attachCommand: "tmux",
  });

const idOf = (row: ListRow) => (row.kind === "shell" ? row.shell.id : row.thread.id);
const threadRows = ({ rows }: SessionGroup) =>
  rows.flatMap((row) => (row.kind === "thread" ? row : []));

/** Each row as `guides + connector + id`, so a test reads like the list. */
const drawn = (list: readonly SessionGroup[]) =>
  list.map((group) =>
    group.rows.map((row) =>
      row.depth === 0
        ? idOf(row)
        : `${row.guides.map((guide) => (guide === "pass" ? "│ " : "  ")).join("")}${row.isLast ? "└ " : "├ "}${idOf(row)}`,
    ),
  );

describe("sessionGroups", () => {
  it("leaves out a closed session", () => {
    const closed = { rootId: "old", outcome: "abandoned", reason: null, at: 1 } as const;
    expect(drawn(groups([session("quick"), session("old", { closed })]))).toEqual([["quick"]]);
  });

  it("nests a session's agents below it, and opens only the session on screen", () => {
    expect(drawn(groups(PROJECT, { currentId: "a1-cookies" }))).toEqual([
      ["web", "├ a-router", "│ └ a1-cookies", "├ b-mock", "└ c-list"],
      ["quick"],
    ]);
    expect(drawn(groups(PROJECT, { currentId: "quick" }))).toEqual([["web"], ["quick"]]);
  });

  it("keeps what the user opened or folded, whichever session is on screen", () => {
    const folds = new Map([
      ["web", true],
      ["a-router", false],
    ]);
    expect(drawn(groups(PROJECT, { currentId: "quick", folds }))[0]).toEqual([
      "web",
      "├ a-router",
      "├ b-mock",
      "└ c-list",
    ]);
    const folded = groups(PROJECT, { currentId: "web", folds: new Map([["web", false]]) });
    expect(drawn(folded)[0]).toEqual(["web"]);
  });

  it("puts the most urgent state below a folded row on it, and its own once open (SE-5)", () => {
    const toneOfWeb = (threads: readonly ChatRow[], currentId?: string) =>
      groups(threads, { currentId })
        .filter((group) => group.id === "web")
        .flatMap(threadRows)[0]?.tone;
    expect(toneOfWeb(PROJECT)).toBe("attention");
    expect(toneOfWeb(PROJECT, "web")).toBe("neutral");
    expect(toneOfWeb(PROJECT.filter(({ id }) => id !== "a1-cookies"))).toBe("running");
  });

  it("counts done agents at every depth, and notes only what the mark does not say", () => {
    const notes = groups(PROJECT, { currentId: "web" }).flatMap((group) =>
      threadRows(group).map((row) => [row.thread.id, row.note?.text]),
    );
    expect(Object.fromEntries(notes)).toEqual({
      web: "1/4 done",
      "a-router": undefined,
      "a1-cookies": "Your turn",
      "b-mock": undefined,
      "c-list": "Waiting on sibling",
      quick: undefined,
    });
  });

  it("puts shells after the agents of their session or agent, and the others last (SH-1)", () => {
    const shells = [
      shell("dev", null),
      shell("on-web", "web"),
      shell("on-cookies", "a1-cookies"),
      shell("on-gone", "gone"),
    ];
    expect(drawn(groups(PROJECT, { currentId: "on-cookies", shells }))).toEqual([
      [
        "web",
        "├ a-router",
        "│ └ a1-cookies",
        "│   └ on-cookies",
        "├ b-mock",
        "├ c-list",
        "└ on-web",
      ],
      ["quick"],
      ["dev"],
      ["on-gone"],
    ]);
  });

  it("leaves out archived sessions, and moves an orphan agent to its session", () => {
    const threads = [
      session("web"),
      thread("orphan", { parentId: "gone" }),
      session("old", { archived: true }),
      thread("under-old", { rootId: "old", archivedAncestor: { id: "old", title: "old" } }),
    ];
    expect(drawn(groups(threads, { currentId: "web" }))).toEqual([["web", "└ orphan"]]);
  });
});

describe("neighboursOf", () => {
  const around = (threads: readonly ChatRow[], id: string) => {
    const found = neighboursOf(threads, id);
    return found && [found.previous?.thread.id, found.next?.thread.id];
  };

  it("steps through a session in the order the list shows it", () => {
    expect(around(PROJECT, "web")).toEqual([undefined, "a-router"]);
    expect(around(PROJECT, "a-router")).toEqual(["web", "a1-cookies"]);
    expect(around(PROJECT, "a1-cookies")).toEqual(["a-router", "b-mock"]);
    expect(around(PROJECT, "c-list")).toEqual(["b-mock", undefined]);
  });

  it("has none for a session without agents, or a thread that is not open", () => {
    expect(around(PROJECT, "quick")).toBeUndefined();
    expect(around(PROJECT, "gone")).toBeUndefined();
    expect(around([session("web"), thread("old", { archived: true })], "old")).toBeUndefined();
  });
});
