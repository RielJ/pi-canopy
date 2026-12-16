import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { NoThreadsYet, RootNotFound } from "../graph-empty";

describe("NoThreadsYet", () => {
  it("offers one action, a new root, when it has a handler", async () => {
    const onCreateRoot = vi.fn<() => void>();
    const { rerender } = render(<NoThreadsYet onCreateRoot={onCreateRoot} />);
    expect(screen.getAllByRole("button")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "Plant a root" }));
    expect(onCreateRoot).toHaveBeenCalledOnce();

    rerender(<NoThreadsYet />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("RootNotFound", () => {
  it("says the root is missing and goes back to all roots", async () => {
    const onShowAll = vi.fn<() => void>();
    render(<RootNotFound onShowAll={onShowAll} />);
    expect(screen.getByText("Root not found")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Show all roots" }));
    expect(onShowAll).toHaveBeenCalledOnce();
  });
});
