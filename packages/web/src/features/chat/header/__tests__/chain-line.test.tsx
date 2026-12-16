import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ChainLine, chainLineText } from "../chain-line";

describe("chainLineText", () => {
  it("names the step, and the node it waits for when one is not Done (U6)", () => {
    expect(chainLineText({ step: 1, of: 3 })).toBe("Chain step 1 of 3, shared worktree");
    expect(chainLineText({ step: 3, of: 3, after: { id: "t-2", title: "Two" } })).toBe(
      'Chain step 3 of 3, shared worktree · waits for "Two"',
    );
  });
});

describe("ChainLine", () => {
  it("renders the line as text", () => {
    render(<ChainLine chain={{ step: 2, of: 2 }} />);
    expect(screen.getByText("Chain step 2 of 2, shared worktree").tagName).toBe("P");
  });
});
