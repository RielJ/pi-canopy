import { act, render, renderHook, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { GraphViewMode } from "../../search";
import { GraphViewToggle } from "../graph-view-toggle";
import { useMediaQuery } from "@/lib/use-media-query";

describe("GraphViewToggle", () => {
  it("is pressed while the list shows, and switches to the other view", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn<(view: GraphViewMode) => void>();
    const { rerender } = render(<GraphViewToggle view="graph" onChange={onChange} />);
    const toggle = screen.getByRole("button", { name: "List view" });
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    await user.click(toggle);
    expect(onChange).toHaveBeenLastCalledWith("list");

    rerender(<GraphViewToggle view="list" onChange={onChange} />);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    await user.click(toggle);
    expect(onChange).toHaveBeenLastCalledWith("graph");
  });

  it("names the next view in a tooltip on keyboard focus", async () => {
    const user = userEvent.setup();
    render(<GraphViewToggle view="graph" onChange={() => {}} />);
    await user.tab();
    expect(screen.getByRole("button", { name: "List view" })).toHaveFocus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent("Show as a list");
  });

  it("keeps the list icon in both states, so the icon and the pressed state agree", () => {
    const { rerender } = render(<GraphViewToggle view="graph" onChange={() => {}} />);
    const icon = () => screen.getByRole("button", { name: "List view" }).querySelector("svg");
    expect(icon()).toHaveClass("lucide-list-tree");
    rerender(<GraphViewToggle view="list" onChange={() => {}} />);
    expect(icon()).toHaveClass("lucide-list-tree");
  });
});

describe("useMediaQuery", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads the query on first render and follows its changes", () => {
    let matches = true;
    const listeners = new Set<() => void>();
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query,
      get matches() {
        return matches;
      },
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    }));
    const { result, unmount } = renderHook(() => useMediaQuery("(max-width: 640px)"));
    expect(result.current).toBe(true);

    act(() => {
      matches = false;
      for (const listener of listeners) listener();
    });
    expect(result.current).toBe(false);
    unmount();
    expect(listeners.size).toBe(0);
  });
});
