import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { RootNotFound } from "./graph-empty";

describe("RootNotFound", () => {
  it("says the root is missing and goes back to all roots", async () => {
    const onShowAll = vi.fn<() => void>();
    render(<RootNotFound onShowAll={onShowAll} />);
    expect(screen.getByText("Root not found")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Show all roots" }));
    expect(onShowAll).toHaveBeenCalledOnce();
  });
});
