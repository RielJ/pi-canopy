import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ToggleGroup, ToggleGroupItem } from "../toggle-group";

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

  it("keeps every border on a joined item, so the picked one is outlined on all four sides", () => {
    // Joined items used to drop their left border (border-l-0). A picked Manual between Off and
    // Auto then showed the primary colour on three sides and Off's grey border on the fourth.
    render(
      <ToggleGroup type="single" variant="outline" spacing={0} aria-label="Mode" value="manual">
        <ToggleGroupItem value="off">Off</ToggleGroupItem>
        <ToggleGroupItem value="manual">Manual</ToggleGroupItem>
        <ToggleGroupItem value="auto">Auto</ToggleGroupItem>
      </ToggleGroup>,
    );
    const middle = screen.getByRole("radio", { name: "Manual" });
    const tokens = middle.className.split(" ");
    expect(tokens.filter((token) => /border-[lt]-0$/.test(token))).toEqual([]);
    // Neighbours overlap by one pixel instead, and the picked item draws on top.
    expect(tokens.some((token) => token.endsWith(":not-first:-ml-px"))).toBe(true);
    expect(tokens).toContain("data-[state=on]:z-10");
    // Only within the group: without this it also draws over sticky headers and footers (F205).
    expect(screen.getByRole("radiogroup", { name: "Mode" })).toHaveClass("isolate");
  });
});
