import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { ThreadFilter } from "../filter";
import { GraphFilter } from "../graph-filter";

/** Holds the filter the way the route does, and records every change. */
function Harness({
  initial,
  titleSearch,
  onChange,
}: {
  initial: ThreadFilter;
  titleSearch?: boolean;
  onChange(filter: ThreadFilter): void;
}) {
  const [filter, setFilter] = useState(initial);
  return (
    <GraphFilter
      filter={filter}
      titleSearch={titleSearch}
      onChange={(next) => {
        setFilter(next);
        onChange(next);
      }}
    />
  );
}

function setup(initial: ThreadFilter = {}, titleSearch?: boolean) {
  const onChange = vi.fn<(filter: ThreadFilter) => void>();
  render(<Harness initial={initial} titleSearch={titleSearch} onChange={onChange} />);
  return { user: userEvent.setup(), onChange, last: () => onChange.mock.lastCall?.[0] };
}

describe("GraphFilter", () => {
  it("shows no badge until a filter is set", () => {
    setup();
    expect(screen.getByRole("button", { name: "Filter threads" })).not.toHaveTextContent(/\d/);
  });

  it("sets each control and counts them on the button", async () => {
    const { user, last } = setup();
    await user.click(screen.getByRole("button", { name: "Filter threads" }));
    await user.type(screen.getByLabelText("Search titles"), "sync");
    expect(last()).toEqual({ q: "sync" });
    await user.click(screen.getByRole("button", { name: "Running" }));
    await user.click(screen.getByRole("button", { name: "Your turn" }));
    expect(last()?.status).toEqual(["needs_you", "running"]);
    expect(screen.getByRole("button", { name: "Running" })).toHaveAttribute("aria-pressed", "true");
    await user.click(screen.getByRole("button", { name: "Build" }));
    expect(last()?.mode).toEqual(["build"]);
    await user.click(screen.getByRole("switch", { name: /Hide settled/ }));
    expect(last()?.hideSettled).toBe(true);
    expect(screen.getByRole("button", { name: "Filter threads, 5 active" })).toHaveTextContent("5");
    await user.click(screen.getByRole("switch", { name: /Show finished sessions/ }));
    expect(last()?.showMerged).toBe(true);
    expect(screen.getByRole("button", { name: "Filter threads, 6 active" })).toBeInTheDocument();
  });

  it("clears every control at once", async () => {
    const { user, last } = setup({
      q: "sync",
      status: ["done"],
      hideSettled: true,
      showMerged: true,
    });
    await user.click(screen.getByRole("button", { name: "Filter threads, 4 active" }));
    expect(screen.getByLabelText("Search titles")).toHaveValue("sync");
    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(last()).toEqual({});
    expect(screen.getByLabelText("Search titles")).toHaveValue("");
    expect(screen.getByRole("button", { name: "Clear" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Filter threads" })).toBeInTheDocument();
  });

  it("leaves the search to the page's own search bar when titleSearch is off", async () => {
    const { user, last } = setup({ q: "sync", status: ["done"] }, false);
    await user.click(screen.getByRole("button", { name: "Filter threads, 1 active" }));
    expect(screen.queryByLabelText("Search titles")).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Clear" }));
    expect(last()).toEqual({ q: "sync" });
    expect(screen.getByRole("button", { name: "Clear" })).toBeDisabled();
  });
});
