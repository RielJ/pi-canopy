import type { ChatRow } from "@pi-canopy/shared/threads/chat-list";
import { describe, expect, it } from "vitest";
import { type Shell, ShellSchema } from "@pi-canopy/shared/shells/shell";
import { neighboursOf, sessionGroups, type ListRow, type SessionGroup } from "../session-rows";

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
  thread("c-list", { number: 4, status: { kind: "waiting_on_sibling" } }),
  thread("a-router", { number: 2, status: { kind: "building" } }),
  thread("a1-cookies", { number: 5, parentId: "a-router", status: NEEDS, lastActivityAt: 9 }),
  thread("b-mock", { number: 3, lifecycle: "completed", status: { kind: "done" } }),
];

function groups(
  threads: readonly ChatRow[],
  { currentId, folds = new Map(), ...options }: Partial<Parameters<typeof sessionGroups>[1]> = {},
) {
  return sessionGroups(threads, { currentId, folds, ...options });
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
  // The graph's shape (`treeEdges`): the two never disagree on what is below what.
  it("puts a node below the deepest one it continues, as the graph does", () => {
    const list = groups(
      [
        session("web", { number: 1 }),
        thread("contract", { number: 2, lifecycle: "completed", status: { kind: "done" } }),
        thread("select", { number: 3, continues: ["contract"] }),
        thread("arrange", { number: 4, continues: ["contract"] }),
        thread("fixes", { number: 5 }),
        thread("paste", { number: 6, continues: ["select", "fixes"] }),
      ],
      { currentId: "web" },
    );
    expect(
      list[0]?.rows.map((row) => (row.kind === "thread" ? [row.thread.id, row.depth] : [])),
    ).toEqual([
      ["web", 0],
      ["contract", 1],
      ["select", 2],
      ["paste", 3],
      ["arrange", 2],
      ["fixes", 1],
    ]);
  });

  it("indents a deep session in smaller steps, so its deepest titles keep their room", () => {
    const chain = (length: number) =>
      groups(
        [
          session("web", { number: 1 }),
          ...Array.from({ length }, (_, index) =>
            thread(`n${index + 2}`, {
              number: index + 2,
              ...(index === 0 ? {} : { continues: [`n${index + 1}`] }),
            }),
          ),
        ],
        { currentId: "web" },
      )[0]?.indent;
    expect([1, 6, 8, 12, 30].map(chain)).toEqual([20, 20, 15, 10, 8]);
  });

  it("keeps a node at its parent when the one it continues is put away", () => {
    const list = groups(
      [
        session("web", { number: 1 }),
        thread("old", { number: 2, archived: true }),
        thread("next", { number: 3, continues: ["old"] }),
      ],
      { currentId: "web" },
    );
    expect(drawn(list)).toEqual([["web", "└ next"]]);
  });

  it("lists a session's nodes by number, whatever their ids and activity", () => {
    const list = groups(
      [
        session("web", { number: 1 }),
        thread("a", { number: 10, lastActivityAt: 9 }),
        thread("z", { number: 2 }),
        thread("m", { number: 3, lastActivityAt: 5 }),
      ],
      { currentId: "web" },
    );
    expect(drawn(list)).toEqual([["web", "├ z", "├ m", "└ a"]]);
  });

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
      "c-list": "Waiting to start",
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

  it("names what is below a row that folds", () => {
    const holds = (id: string, options: Parameters<typeof groups>[1] = {}) =>
      groups([session("late"), ...PROJECT], options)
        .flatMap(threadRows)
        .find((row) => row.thread.id === id)?.holds;
    const started = new Map([["late", "web"]]);
    expect(holds("quick")).toBe("");
    expect(holds("web")).toBe("Agents");
    expect(holds("web", { started })).toBe("Agents and sessions");
    expect(holds("quick", { started: new Map([["late", "quick"]]) })).toBe("Sessions");
    expect(holds("quick", { shells: [shell("s", "quick")] })).toBe("Shells");
    expect(holds("web", { started, shells: [shell("s", "web")] })).toBe(
      "Agents, shells and sessions",
    );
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

describe("sessions that a session started", () => {
  const agentOf = (rootId: string, id: string, overrides: Partial<ChatRow> = {}) =>
    thread(id, { rootId, parentId: rootId, ...overrides });
  const THREADS = [
    session("starter", { lastActivityAt: 1 }),
    agentOf("starter", "planner", { lifecycle: "completed", status: { kind: "done" } }),
    session("late", { lastActivityAt: 9, status: NEEDS }),
    session("keys", { status: { kind: "building" } }),
    agentOf("keys", "k1"),
    session("other", { lastActivityAt: 5 }),
  ];
  const started = new Map([
    ["late", "starter"],
    ["keys", "starter"],
  ]);

  it("shows them below their starter, open by default, with their own agents folded", () => {
    const list = groups(THREADS, { started });
    expect(drawn(list)).toEqual([["starter", "├ planner", "├ late", "└ keys"], ["other"]]);
    const rows = list.flatMap(threadRows);
    expect(rows.map((row) => [row.thread.id, row.isSession, row.isOpen, row.note?.text])).toEqual([
      ["starter", true, true, "1/1 done"],
      ["planner", false, undefined, undefined],
      ["late", true, undefined, "Your turn"],
      ["keys", true, false, "0/1 done"],
      ["other", true, undefined, undefined],
    ]);
  });

  it("opens the one on screen, with its agents and shells in it", () => {
    const shells = [shell("dev", "starter"), shell("on-keys", "keys")];
    expect(drawn(groups(THREADS, { started, shells, currentId: "k1" }))[0]).toEqual([
      "starter",
      "├ planner",
      "├ dev",
      "├ late",
      "└ keys",
      "  ├ k1",
      "  └ on-keys",
    ]);
  });

  it("shows one below the agent that started it, and opens the way to it", () => {
    const byAgent = new Map([["late", "planner"]]);
    expect(drawn(groups(THREADS, { started: byAgent }))[0]).toEqual([
      "starter",
      "└ planner",
      "  └ late",
    ]);
  });

  it("puts their most urgent state on a folded starter", () => {
    const [first] = groups(THREADS, { started, folds: new Map([["starter", false]]) });
    expect(first?.rows).toMatchObject([{ isOpen: false, tone: "attention" }]);
  });

  it("shows one on its own when its starter is closed, archived or not in the list", () => {
    const closed = { rootId: "starter", outcome: "done", reason: null, at: 1 } as const;
    const late = session("late");
    for (const threads of [
      [session("starter", { closed }), late],
      [session("starter", { archived: true }), late],
      [late],
    ]) {
      expect(drawn(groups(threads, { started }))).toEqual([["late"]]);
    }
    // The agent is here, its session is not.
    const stray = [agentOf("gone", "stray"), late];
    expect(drawn(groups(stray, { started: new Map([["late", "stray"]]) }))).toEqual([["late"]]);
  });

  it("keeps every session when bad data goes in a circle", () => {
    const idsIn = (threads: readonly ChatRow[], circle: ReadonlyMap<string, string>) =>
      groups(threads, { started: circle })
        .flatMap(({ rows }) => rows.map(idOf))
        .toSorted();
    const abc = [session("a"), session("b"), session("c")];
    const loop = new Map([
      ["a", "b"],
      ["b", "c"],
      ["c", "a"],
    ]);
    expect(idsIn(abc, loop)).toEqual(["a", "b", "c"]);
    expect(idsIn([session("a")], new Map([["a", "a"]]))).toEqual(["a"]);
    const own = [session("a"), agentOf("a", "a1")];
    expect(
      groups(own, { started: new Map([["a", "a1"]]), currentId: "a" }).flatMap(threadRows),
    ).toHaveLength(2);
  });

  it("shows each session in exactly one of Active and Done", () => {
    const split = (doneIds: readonly string[]) => {
      const done = new Set(doneIds);
      const shells = [shell("dev", null), shell("on-late", "late")];
      const of = (showsDone: boolean) =>
        drawn(groups(THREADS, { started, shells, isListed: (id) => done.has(id) === showsDone }));
      return { active: of(false), done: of(true) };
    };
    expect(split(["late"])).toEqual({
      active: [["other"], ["starter", "├ planner", "└ keys"], ["dev"]],
      done: [["late"]],
    });
    expect(split(["starter"])).toEqual({
      active: [["late"], ["other"], ["keys"], ["dev"]],
      done: [["starter"]],
    });
    expect(split(["starter", "late"]).done).toEqual([["starter", "├ planner", "└ late"]]);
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
