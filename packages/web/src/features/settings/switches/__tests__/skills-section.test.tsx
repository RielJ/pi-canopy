import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ListStatus, NoneFound } from "../skills-section";

describe("ListStatus", () => {
  it("shows a failed list's error with Retry", async () => {
    const onRetry = vi.fn<() => void>();
    render(<ListStatus error={new Error("Skills failed to load.")} onRetry={onRetry} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Skills failed to load.");
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(onRetry).toHaveBeenCalledOnce();
  });

  it("shows skeletons while loading", () => {
    render(<ListStatus error={null} onRetry={() => {}} />);
    expect(screen.getByLabelText("Loading")).toHaveAttribute("aria-busy", "true");
    expect(screen.queryByRole("button", { name: "Retry" })).not.toBeInTheDocument();
  });
});

describe("NoneFound", () => {
  it("names where it looked and points at Add", () => {
    render(<NoneFound title="No skills found" where=".agents/skills" />);
    expect(screen.getByText(/Looked in/)).toHaveTextContent(
      "Looked in .agents/skills. Use Add to install one.",
    );
  });
});
