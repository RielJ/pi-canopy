import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { GroupHeader } from "../group-header";

describe("GroupHeader", () => {
  it("is a level-2 heading carrying the group's name and row count", () => {
    render(<GroupHeader id="g-ready" label="Ready" count={4} />);
    const heading = screen.getByRole("heading", { level: 2 });
    expect(heading).toHaveAttribute("id", "g-ready");
    expect(heading).toHaveTextContent("Ready4");
    expect(heading.className).not.toContain("tracking-");
  });
});
