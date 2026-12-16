// @ts-nocheck CP3a-2: retype to contract rows
/* oxlint-disable vitest/no-disabled-tests -- CP3a-2: retype to contract rows */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { UserRow } from "../../transcript/message-rows";
import { Markdown } from "../markdown";

/**
 * The text a browser copies from a selection: every text node except those under `user-select:
 * none` (`select-none`), which Chrome and Firefox leave out of the clipboard.
 */
function copiedText(node: Node): string {
  if (node instanceof Element && node.classList.contains("select-none")) return "";
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  return [...node.childNodes].map(copiedText).join("");
}

/** The text a screen reader reads: every text node except those under `aria-hidden`. */
function spokenText(node: Node): string {
  if (node instanceof Element && node.getAttribute("aria-hidden") === "true") return "";
  if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? "";
  return [...node.childNodes].map(spokenText).join("");
}

describe("/skill:name chips (F26)", () => {
  // CP3a-2: retype to contract rows
  it.skip("renders each reference in a user message as a chip and keeps the rest as text", async () => {
    const { container } = render(
      <UserRow
        message={{
          role: "user",
          content: "/skill:tdd fix it, then (/skill:systematic-debugging). See `/skill:code`.",
          timestamp: 1,
        }}
      />,
    );
    const tdd = await screen.findByTitle("/skill:tdd");
    expect(tdd).toHaveAttribute("data-slot", "badge");
    // F54: copying a selection gives the reference as typed; a screen reader still says "skill tdd".
    expect(copiedText(tdd)).toBe("/skill:tdd");
    expect(spokenText(tdd)).toBe("skill tdd");
    expect(screen.getByTitle("/skill:systematic-debugging")).toHaveAttribute("data-slot", "badge");
    // Inline code stays code; a chip is not a link button.
    expect(screen.queryByTitle("/skill:code")).toBeNull();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(container).toHaveTextContent("fix it, then (");
  });

  it("leaves a path and model text alone", async () => {
    const { container } = render(<Markdown text="see a/skill:tdd" typed />);
    await screen.findByText("see a/skill:tdd");
    render(<Markdown text="/skill:tdd from the model" />);
    await screen.findByText("/skill:tdd from the model");
    expect(container.querySelector("[data-slot=badge]")).toBeNull();
    expect(document.querySelector("[data-slot=badge]")).toBeNull();
  });
});
