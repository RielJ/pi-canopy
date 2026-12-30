import { cleanup, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { graphNode } from "@/mocks/graph-mock";
import type { Emphasis } from "../graph-context";
import type { CardTask } from "../card-task";
import { ThreadCard } from "../thread-card";

function renderCard(node: ReturnType<typeof graphNode>, task?: CardTask): HTMLElement {
  render(
    <ThreadCard
      node={node}
      task={task}
      emphasis="normal"
      tabbable
      onOpen={() => {}}
      onKeyDown={() => {}}
      onHighlight={() => {}}
    />,
  );
  return screen.getByRole("button");
}

describe("ThreadCard: a thread that has taken a task (tracker FR-G2)", () => {
  it("shows the task's kind, and the task's unblocks N in the accent colour", () => {
    const card = renderCard(graphNode("n", { title: "Cookie race", taskId: "task-4" }), {
      kind: "bug",
      unblocks: 2,
      others: 0,
    });
    expect(card).toHaveAccessibleName(/^Head Cookie race, .*, Bug task, unblocks 2, ID n$/);
    expect(card).toHaveTextContent("Bug");
    expect(screen.getByText("unblocks 2")).toHaveClass("text-primary");
  });

  it("hides unblocks at 0, and keeps the thread's own count then", () => {
    const card = renderCard(graphNode("n", { title: "Q", taskId: "t", unblocks: 1 }), {
      kind: "question",
      unblocks: 0,
      others: 0,
    });
    expect(card).toHaveAccessibleName(/, Question task, unblocks 1, ID n$/);
  });

  it("counts the other tasks the thread has taken", () => {
    const task = { kind: "feature", unblocks: 0, others: 1 } as const;
    const card = renderCard(graphNode("n", { title: "Export" }), task);
    expect(card).toHaveTextContent("Feature +1");
    expect(card).toHaveAccessibleName(/, Feature task and 1 more, ID n$/);
  });

  it("shows nothing extra when the task isn't in the list", () => {
    const card = renderCard(graphNode("n", { title: "Gone", taskId: "task-x" }));
    expect(card).not.toHaveTextContent(/Bug|Question|Feature|unblocks/);
    expect(card).toHaveAccessibleName(/^Head Gone, [^,]+, ID n$/);
  });
});

describe("ThreadCard: how long the node has worked", () => {
  it("shows the time so far, and counts on only while it works", () => {
    const minute = 60_000;
    const stopped = renderCard(graphNode("a", { title: "A", work: { ms: 65 * minute } }));
    expect(stopped).toHaveTextContent("· 1h 05m");
    cleanup();
    const work = { ms: 10 * minute, since: Date.now() - 2.5 * minute };
    expect(renderCard(graphNode("b", { title: "B", work }))).toHaveTextContent("· 12m");
  });
});

describe("ThreadCard: a feature root's review state (pi-kit RS-5)", () => {
  it.each([
    ["ready_for_review", { kind: "idle" }, "Ready for review"],
    ["approved", { kind: "done" }, "Approved"],
    ["approved", { kind: "needs_you", cause: "turn_finished" }, "Approved"],
  ] as const)("shows %s in place of a quiet status", (reviewState, status, text) => {
    const card = renderCard(graphNode("n", { title: "Tooltips", status, reviewState }));
    expect(card).toHaveTextContent(text);
    expect(card).toHaveAccessibleName(new RegExp(text));
  });

  it("keeps a status that asks for something", () => {
    const status = { kind: "needs_you", cause: "ask_user" } as const;
    const card = renderCard(graphNode("n", { title: "T", status, reviewState: "approved" }));
    expect(card).not.toHaveTextContent("Approved");
  });
});

const GLOW = "shadow-[0_0_0_1px_var(--status-attention)]";

function needsYouCard(emphasis: Emphasis): HTMLElement {
  const node = graphNode("n", {
    title: "Cookie sessions",
    status: { kind: "needs_you", cause: "ask_user" },
  });
  render(
    <ThreadCard
      node={node}
      emphasis={emphasis}
      tabbable
      onOpen={() => {}}
      onKeyDown={() => {}}
      onHighlight={() => {}}
    />,
  );
  return screen.getByRole("button", { name: /Cookie sessions/ });
}

describe("ThreadCard: Band", () => {
  it.each([
    [{ kind: "done" }, "border-border"],
    [{ kind: "building" }, "border-border"],
    [{ kind: "discussing" }, "border-border"],
    [{ kind: "failed", reason: "boom" }, "border-destructive/60"],
    [{ kind: "idle" }, "border-border"],
  ] as const)("outlines %o with %s: the band carries the state", (status, border) => {
    expect(renderCard(graphNode("n", { status }))).toHaveClass(border);
  });

  it.each([
    [{ kind: "done" }, "bg-status-done/12"],
    [{ kind: "building" }, "bg-status-building/12"],
    [{ kind: "discussing" }, "bg-status-running/12"],
    [{ kind: "failed", reason: "boom" }, "bg-destructive/12"],
    [{ kind: "needs_you", cause: "ask_user" }, "bg-status-attention/15"],
  ] as const)("tints the band of %o with %s", (status, fill) => {
    const card = renderCard(graphNode("n", { status }));
    expect(card.querySelector("[data-band]")).toHaveClass(fill);
  });

  it("leaves a waiting band unfilled, with a dashed rule", () => {
    const card = renderCard(graphNode("n", { status: { kind: "queued", position: 1 } }));
    expect(card.querySelector("[data-band]")).toHaveClass("border-dashed");
    expect(card.querySelector("[data-band]")?.className).not.toMatch(/\bbg-/);
  });

  it("puts the label, tag and task kind in the band, and shows when it last did something", () => {
    const card = renderCard(
      graphNode("n", {
        status: { kind: "building" },
        number: 6,
        lastActivityAt: Date.now() - 5 * 60_000,
      }),
    );
    const band = card.querySelector("[data-band]");
    expect(band).toHaveTextContent("HEAD");
    expect(band).toHaveTextContent("#6");
    expect(band).toHaveTextContent("· 5m");
  });

  it("shows no time on a card that has not started", () => {
    const card = renderCard(graphNode("n", { status: { kind: "queued", position: 1 } }));
    expect(card.querySelector("[data-band]")).not.toHaveTextContent("·");
  });

  it("runs a bar along a Building band only", () => {
    expect(
      renderCard(graphNode("n", { status: { kind: "building" } })).querySelector(
        "[data-testid=building-bar]",
      ),
    ).not.toBeNull();
    cleanup();
    expect(
      renderCard(graphNode("n", { status: { kind: "done" } })).querySelector(
        "[data-testid=building-bar]",
      ),
    ).toBeNull();
  });

  it.each([
    [{ kind: "waiting_on_sibling" }],
    [{ kind: "behind_dep" }],
    [{ kind: "queued", position: 2 }],
  ] as const)("draws a dashed outline while %o waits to start", (status) => {
    expect(renderCard(graphNode("n", { status }))).toHaveClass("border-dashed");
  });

  it("gives Building its own chip colour and a pulsing dot in that colour", () => {
    renderCard(graphNode("n", { status: { kind: "building" } }));
    expect(screen.getByText("Building").parentElement).toHaveClass("text-status-building");
    expect(screen.getByTestId("building-dot")).toHaveClass("bg-status-building");
  });

  it("writes Your turn in full-contrast text on the amber band, never grey", () => {
    renderCard(graphNode("n", { status: { kind: "needs_you", cause: "turn_finished" } }));
    expect(screen.getByText("Your turn").parentElement).toHaveClass("text-foreground");
  });
});

describe("ThreadCard: a Needs-you card", () => {
  it.each(["normal", "lit"] as const)("keeps the amber border and glow when %s", (emphasis) => {
    const card = needsYouCard(emphasis);
    expect(card).toHaveClass("border-status-attention", GLOW);
    expect(card).not.toHaveClass("border-status-attention/40");
  });

  it("dims only its border: no glow, the amber border at 40%, text stays opaque (FR-G11)", () => {
    const card = needsYouCard("dim");
    expect(card).toHaveClass("border-status-attention/40");
    expect(card).not.toHaveClass("border-status-attention", GLOW, "border-border", "opacity-35");
    expect(screen.getByText("Cookie sessions")).toHaveClass("text-muted-foreground");
  });
});

function contentCard({
  node,
  waitingOn = "",
  pausedBy,
  stuckWith,
  wait,
  needsYou = 0,
  unblocksIds,
}: {
  node: ReturnType<typeof graphNode>;
  waitingOn?: string;
  pausedBy?: string;
  stuckWith?: string;
  wait?: { settled: number; total: number };
  needsYou?: number;
  unblocksIds?: string;
}): HTMLElement {
  render(
    <ThreadCard
      node={node}
      waitingOn={waitingOn}
      pausedBy={pausedBy}
      stuckWith={stuckWith}
      wait={wait}
      needsYou={needsYou}
      unblocksIds={unblocksIds}
      emphasis="normal"
      tabbable
      onOpen={() => {}}
      onKeyDown={() => {}}
      onHighlight={() => {}}
    />,
  );
  return screen.getByRole("button");
}

describe("ThreadCard: content and roll-ups (thread-structure FR-G4, FR-G5, FR-G10)", () => {
  it("shows the goal on one line under a one-line title", () => {
    contentCard({ node: graphNode("n", { title: "Parser", goal: "Add the parser." }) });
    expect(screen.getByText("Add the parser.")).toHaveClass("truncate");
    expect(screen.getByText("Parser")).toHaveClass("line-clamp-1");
  });

  it("gives the title two lines when there is no goal", () => {
    contentCard({ node: graphNode("n", { title: "Parser" }) });
    expect(screen.getByText("Parser")).toHaveClass("line-clamp-2");
  });

  it("shows the tree number beside the label, so `unblocks #6` can be found on the tree", () => {
    const card = contentCard({
      node: graphNode("n", { title: "Parser", shortId: "17398", number: 6 }),
    });
    expect(screen.getByText("#6")).toHaveClass("font-mono");
    expect(screen.queryByText("17398")).toBeNull();
    expect(card).toHaveAccessibleName(/^Head Parser, .*, ID #6$/);
  });

  it("shows the ID, with the old number on hover", () => {
    const card = contentCard({
      node: graphNode("n", { label: "THREAD", title: "Parser", number: 14, nodeLabel: "10A.11A" }),
    });
    expect(screen.getByText("10A.11A")).toHaveAttribute("title", "Number #14");
    expect(card).toHaveAccessibleName(/, ID 10A\.11A$/);
  });

  it("marks a node that started early", () => {
    const card = contentCard({ node: graphNode("n", { startedEarly: true }) });
    expect(screen.getByText("early")).toBeInTheDocument();
    expect(card).toHaveAccessibleName(/, started early/);
  });

  it("says a node is paused and what it needed, without a hover", () => {
    const paused = graphNode("n", {
      goal: "Add the parser.",
      status: { kind: "waiting_on_sibling" },
      pausedBy: ["gone"],
    });
    const card = contentCard({ node: paused, pausedBy: "3A Colours (the colour file)" });
    expect(card).toHaveTextContent("Paused");
    expect(screen.getByText("Needs 3A Colours (the colour file)")).toBeInTheDocument();
    expect(card).toHaveAccessibleName(/paused, needs 3A Colours \(the colour file\)/);
  });

  it("says which nodes it is stuck with", () => {
    const stuck = graphNode("n", { status: { kind: "waiting_on_sibling" }, stuckWith: ["b"] });
    const card = contentCard({ node: stuck, stuckWith: "3B, 3B.5A" });
    expect(screen.getByText("Stuck")).toBeInTheDocument();
    expect(screen.getByText("Stuck with 3B, 3B.5A")).toBeInTheDocument();
    expect(card).toHaveAccessibleName(/stuck with 3B, 3B\.5A/);
  });

  it("shows the short ID when the server sent no number", () => {
    const card = contentCard({ node: graphNode("n", { title: "Parser", shortId: "17398" }) });
    expect(screen.getByText("17398")).toHaveClass("font-mono");
    expect(card).toHaveAccessibleName(/^Head Parser, .*, ID 17398$/);
  });

  it("names the IDs behind unblocks N in the accessible name and the tooltip", () => {
    const card = contentCard({
      node: graphNode("n", { title: "Parser", unblocks: 2 }),
      unblocksIds: "#11, #12",
    });
    expect(card).toHaveAccessibleName(/, unblocks 2: #11, #12, ID n$/);
    expect(screen.getByText("unblocks #11, #12")).toHaveAttribute("title", "Unblocks #11, #12");
  });

  it("shows the first three unblocked tags on the card and all of them in the tooltip", () => {
    contentCard({
      node: graphNode("n", { unblocks: 5 }),
      unblocksIds: "#2, #3, #4, #5, #6",
    });
    expect(screen.getByText("unblocks #2, #3, #4 +2")).toHaveAttribute(
      "title",
      "Unblocks #2, #3, #4, #5, #6",
    );
  });

  it("shows the count when the tags are not known", () => {
    contentCard({ node: graphNode("n", { unblocks: 2 }) });
    expect(screen.getByText("unblocks 2")).toBeInTheDocument();
  });

  it("shows the number in place of the short ID when the node has one", () => {
    const card = contentCard({ node: graphNode("n", { title: "Parser", number: 3 }) });
    expect(card).toHaveAccessibleName(/, ID #3$/);
  });

  it("shows the mode in the footer", () => {
    const card = contentCard({ node: graphNode("n", { mode: "build", modelShortName: null }) });
    expect(card).toHaveTextContent("build");
  });

  it("counts a sibling wait in the band and names the blockers in the accessible name", () => {
    const card = contentCard({
      node: graphNode("n", { title: "Wire-up", status: { kind: "waiting_on_sibling" } }),
      waitingOn: "Parser\nLexer",
      wait: { settled: 1, total: 3 },
    });
    expect(screen.getByText("Waiting 1/3").closest("[data-band]")).not.toBeNull();
    expect(card).not.toHaveTextContent("Parser");
    expect(card).toHaveAccessibleName(/, waiting on Parser, Lexer/);
    expect(card).toHaveAttribute("title", "Waiting on\nParser\nLexer");
  });

  it("does not count siblings that are all done: it waits for a free place", () => {
    const card = contentCard({
      node: graphNode("n", { status: { kind: "waiting_on_sibling" } }),
      wait: { settled: 3, total: 3 },
    });
    expect(card).toHaveTextContent("Waiting to start");
  });

  it("names what a parent waits on, not only a sibling wait", () => {
    const card = contentCard({
      node: graphNode("n", { status: { kind: "waiting", settled: 0, total: 1 } }),
      waitingOn: "#4 Lexer",
    });
    expect(card).toHaveAccessibleName(/, waiting on #4 Lexer/);
  });

  it("keeps the plain label when the names are not known", () => {
    const card = contentCard({ node: graphNode("n", { status: { kind: "waiting_on_sibling" } }) });
    expect(card).toHaveTextContent("Waiting to start");
  });

  it("shows a parent's done count in the pill and how many children need you", () => {
    const card = contentCard({
      node: graphNode("h", { status: { kind: "waiting", settled: 2, total: 4 } }),
      needsYou: 3,
    });
    expect(card).toHaveTextContent("Waiting 2/4");
    expect(screen.getByText(/3 need you/)).toHaveClass("text-foreground");
    expect(card).toHaveAccessibleName(/, 3 need you/);
  });

  it("shows how many times its parent reopened it, and Looping (thread-structure FR-G6)", () => {
    const card = contentCard({
      node: graphNode("c", { status: { kind: "needs_you", cause: "looping" }, reopens: 1 }),
      needsYou: 0,
    });
    expect(card).toHaveTextContent("Looping");
    expect(screen.getByText("reopened 1")).toHaveClass("text-foreground");
    expect(card).toHaveAccessibleName(/, Looping, reopened 1, ID c$/);
  });

  it("shows each live background run with how many of its members finished", () => {
    const card = contentCard({
      node: graphNode("c", {
        backgroundRuns: [{ runId: "plan-1", kind: "plan", finished: 1, total: 4 }],
      }),
    });
    expect(screen.getByTestId("background-run-badge")).toHaveTextContent("plan_multi 1/4");
    expect(card).toHaveAccessibleName(/, plan_multi 1\/4 running in the background/);
  });

  it("shows no reopen count at zero", () => {
    const card = contentCard({ node: graphNode("c"), needsYou: 0 });
    expect(card).not.toHaveTextContent("reopened");
  });

  it("puts a pulsing dot beside Building that stops under reduced motion", () => {
    contentCard({ node: graphNode("n", { status: { kind: "building" } }) });
    expect(screen.getByTestId("building-dot")).toHaveClass(
      "animate-pulse",
      "motion-reduce:animate-none",
    );
  });

  it("has no Building dot for any other status", () => {
    contentCard({ node: graphNode("n", { status: { kind: "ready" } }) });
    expect(screen.queryByTestId("building-dot")).toBeNull();
  });
});

describe("ThreadCard: the tree-finished moment", () => {
  function card(node: ReturnType<typeof graphNode>) {
    return (
      <ThreadCard
        node={node}
        emphasis="normal"
        tabbable
        onOpen={() => {}}
        onKeyDown={() => {}}
        onHighlight={() => {}}
      />
    );
  }

  it("marks a Done card's chip with a leaf", () => {
    render(card(graphNode("n", { label: "THREAD", kind: "fork", status: { kind: "done" } })));
    expect(screen.getByRole("button").querySelector("[data-glyph]")).toHaveAttribute(
      "data-glyph",
      "leaf",
    );
  });

  it("plays when the head turns Done while it is on screen", () => {
    const { rerender } = render(card(graphNode("n", { status: { kind: "discussing" } })));
    expect(screen.getByRole("button")).not.toHaveAttribute("data-finished");
    rerender(card(graphNode("n", { status: { kind: "done" } })));
    expect(screen.getByRole("button")).toHaveAttribute("data-finished", "true");
  });

  it("does not replay for a tree that was already done when the page opened", () => {
    render(card(graphNode("n", { status: { kind: "done" } })));
    expect(screen.getByRole("button")).not.toHaveAttribute("data-finished");
  });

  it("is the head's moment only: a child turning Done does not play it", () => {
    const child = { label: "THREAD", kind: "fork" } as const;
    const { rerender } = render(card(graphNode("n", { ...child, status: { kind: "discussing" } })));
    rerender(card(graphNode("n", { ...child, status: { kind: "done" } })));
    expect(screen.getByRole("button")).not.toHaveAttribute("data-finished");
  });
});
