import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ToggleGroup, ToggleGroupItem } from "./toggle-group";

/** The Tailwind tokens that apply only while the item is on (`data-[state=on]:…`). */
function onStateTokens(element: HTMLElement): string[] {
  return element.className.split(" ").filter((token) => token.startsWith("data-[state=on]:"));
}

describe("ToggleGroup outline", () => {
  it("marks the picked item with the primary colour, not only bg-muted", () => {
    // bg-muted is one step off the popover in dark mode (0.22 vs 0.2 lightness), so a picked
    // Queued or Build looked the same as its neighbour in Run settings and the Fork dialog.
    render(
      <ToggleGroup type="single" variant="outline" aria-label="Execution" value="queued">
        <ToggleGroupItem value="queued">Queued</ToggleGroupItem>
        <ToggleGroupItem value="off_queue">Off-queue</ToggleGroupItem>
      </ToggleGroup>,
    );
    const on = screen.getByRole("radio", { name: "Queued" });
    expect(on.matches('[data-state="on"]')).toBe(true);
    expect(screen.getByRole("radio", { name: "Off-queue" }).matches('[data-state="on"]')).toBe(
      false,
    );
    expect(onStateTokens(on)).toEqual(
      expect.arrayContaining([
        "data-[state=on]:border-primary/60",
        "data-[state=on]:bg-primary/15",
        "data-[state=on]:text-foreground",
      ]),
    );
    expect(onStateTokens(on)).not.toContain("data-[state=on]:bg-muted");
  });
});
