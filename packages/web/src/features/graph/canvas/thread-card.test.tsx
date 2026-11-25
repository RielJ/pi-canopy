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

  it("dims its border with the card: no glow, the orange border at 40%", () => {
    const card = needsYouCard("dim");
    expect(card).toHaveClass("opacity-35", "border-status-attention/40");
    expect(card).not.toHaveClass("border-status-attention", GLOW, "border-border");
  });
});
