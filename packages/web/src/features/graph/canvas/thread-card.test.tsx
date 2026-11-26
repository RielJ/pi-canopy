import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { graphNode } from "@/mocks/graph-mock";
import type { Emphasis } from "./graph-context";
import type { CardTask } from "./card-task";
import { ThreadCard } from "./thread-card";

function renderCard(node: ReturnType<typeof graphNode>, task?: CardTask): HTMLElement {
  render(
    <ThreadCard
      node={node}
      task={task}
      emphasis="normal"
      tabbable
      onOpen={() => {}}
      onActions={() => {}}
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
    });
    expect(card).toHaveAccessibleName(/^Head Cookie race, .*, Bug task, unblocks 2$/);
    expect(card).toHaveTextContent("Bug");
    expect(screen.getByText("unblocks 2")).toHaveClass("text-primary");
  });

  it("hides unblocks at 0, and keeps the thread's own count then", () => {
    const card = renderCard(graphNode("n", { title: "Q", taskId: "t", unblocks: 1 }), {
      kind: "question",
      unblocks: 0,
    });
    expect(card).toHaveAccessibleName(/, Question task, unblocks 1$/);
  });

  it("shows nothing extra when the task isn't in the list", () => {
    const card = renderCard(graphNode("n", { title: "Gone", taskId: "task-x" }));
    expect(card).not.toHaveTextContent(/Bug|Question|Feature|unblocks/);
    expect(card).toHaveAccessibleName(/^Head Gone, [^,]+$/);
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
      onActions={() => {}}
      onKeyDown={() => {}}
      onHighlight={() => {}}
    />,
  );
  return screen.getByRole("button", { name: /Cookie sessions/ });
}

describe("ThreadCard: a Needs-you card", () => {
  it.each(["normal", "lit"] as const)("keeps the orange border and glow when %s", (emphasis) => {
    const card = needsYouCard(emphasis);
    expect(card).toHaveClass("border-status-attention", GLOW);
    expect(card).not.toHaveClass("border-status-attention/40");
  });

  it("dims only its border: no glow, the orange border at 40%, text stays opaque (FR-G11)", () => {
    const card = needsYouCard("dim");
    expect(card).toHaveClass("border-status-attention/40");
    expect(card).not.toHaveClass("border-status-attention", GLOW, "border-border", "opacity-35");
    expect(screen.getByText("Cookie sessions")).toHaveClass("text-muted-foreground");
  });
});

function contentCard({
  node,
  waitingOn = "",
  needsYou = 0,
}: {
  node: ReturnType<typeof graphNode>;
  waitingOn?: string;
  needsYou?: number;
}): HTMLElement {
  render(
    <ThreadCard
      node={node}
      waitingOn={waitingOn}
      needsYou={needsYou}
      emphasis="normal"
      tabbable
      onOpen={() => {}}
      onActions={() => {}}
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

  it("shows the mode in the footer", () => {
    const card = contentCard({ node: graphNode("n", { mode: "build", modelShortName: null }) });
    expect(card).toHaveTextContent("build");
  });

  it("names what a waiting thread waits on, in the pill and the accessible name", () => {
    const card = contentCard({
      node: graphNode("n", { title: "Wire-up", status: { kind: "waiting_on_sibling" } }),
      waitingOn: "Parser, Lexer",
    });
    expect(card).toHaveTextContent("Waiting on Parser, Lexer");
    expect(card).toHaveAccessibleName(/, waiting on Parser, Lexer/);
  });

  it("keeps the plain label when the names are not known", () => {
    const card = contentCard({ node: graphNode("n", { status: { kind: "waiting_on_sibling" } }) });
    expect(card).toHaveTextContent("Waiting on sibling");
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
    expect(card).toHaveAccessibleName(/, Looping, reopened 1$/);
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
