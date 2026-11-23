import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { graphNode } from "@/mocks/graph-mock";
import type { Emphasis } from "./graph-context";
import { ThreadCard } from "./thread-card";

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
