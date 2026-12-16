import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Sapling } from "../sapling";

describe("Sapling", () => {
  it("is decoration: hidden from screen readers, so the empty state's title names it", () => {
    const { container } = render(<Sapling />);
    const svg = container.querySelector("svg");
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("data-illustration", "sapling");
  });

  it("draws its leaves in the accent and the rest in muted ink, so it follows the theme", () => {
    const { container } = render(<Sapling />);
    expect(container.querySelector("[data-part=leaves]")).toHaveClass("text-primary");
    expect(container.querySelector("[data-part=ground]")).toHaveClass("text-muted-foreground");
  });
});
