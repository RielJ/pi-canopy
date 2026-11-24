import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { UserRow } from "../transcript/message-rows";
import { Markdown } from "./markdown";

describe("/skill:name chips (F26)", () => {
  it("renders each reference in a user message as a chip and keeps the rest as text", async () => {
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
    expect(tdd).toHaveTextContent("skill tdd");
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
