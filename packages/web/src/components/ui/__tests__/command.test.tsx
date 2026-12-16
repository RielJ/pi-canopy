import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { Command, CommandInput, CommandItem, CommandList } from "../command";

/**
 * The CSS selector each Tailwind `data-*` variant in `className` compiles to, e.g.
 * `data-[selected=true]:bg-muted` → `[data-selected="true"]`, `data-selected:bg-muted` →
 * `[data-selected]`. jsdom applies no Tailwind CSS, so the test matches the selectors instead.
 */
function dataVariantSelectors(className: string, attribute: string): string[] {
  const selectors = new Set<string>();
  const presence = `data-${attribute}:`;
  const valued = `data-[${attribute}=`;
  for (const token of className.split(" ")) {
    // Only the element's own state (`data-…:`), not a parent's (`group-data-…`, `in-data-…`).
    if (token.startsWith(presence)) selectors.add(`[data-${attribute}]`);
    if (!token.startsWith(valued)) continue;
    const end = token.indexOf("]:", valued.length);
    if (end !== -1) selectors.add(`[data-${attribute}="${token.slice(valued.length, end)}"]`);
  }
  return [...selectors];
}

function renderItems() {
  render(
    <Command label="Threads">
      <CommandInput placeholder="Search" />
      <CommandList>
        <CommandItem value="alpha">Alpha</CommandItem>
        <CommandItem value="beta">Beta</CommandItem>
        <CommandItem value="gamma" disabled>
          Gamma
        </CommandItem>
      </CommandList>
    </Command>,
  );
  return {
    alpha: screen.getByRole("option", { name: "Alpha" }),
    beta: screen.getByRole("option", { name: "Beta" }),
    gamma: screen.getByRole("option", { name: "Gamma" }),
  };
}

// cmdk measures its list; jsdom has no ResizeObserver.
beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

describe("CommandItem", () => {
  it("styles only the active item as selected", async () => {
    const user = userEvent.setup();
    const { alpha, beta, gamma } = renderItems();
    const selectors = dataVariantSelectors(alpha.className, "selected");
    expect(selectors).not.toEqual([]);
    // cmdk writes data-selected="false" on the others, so `[data-selected]` would match them all.
    for (const selector of selectors) {
      expect(alpha.matches(selector)).toBe(true);
      expect(beta.matches(selector)).toBe(false);
    }

    await user.type(screen.getByRole("combobox"), "{ArrowDown}");
    for (const selector of selectors) {
      expect(alpha.matches(selector)).toBe(false);
      expect(beta.matches(selector)).toBe(true);
      expect(gamma.matches(selector)).toBe(false);
    }
  });

  it("dims only the disabled item", () => {
    const { alpha, gamma } = renderItems();
    const selectors = dataVariantSelectors(alpha.className, "disabled");
    expect(selectors).not.toEqual([]);
    for (const selector of selectors) {
      expect(gamma.matches(selector)).toBe(true);
      expect(alpha.matches(selector)).toBe(false);
    }
  });
});
