import { forkBranch, forkGroup } from "@/mocks/fork-fixtures";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BuildButton, ForkCountChip, openBranchCount } from "./composer-toolbar";

describe("openBranchCount", () => {
  it("counts the unsettled branches of open groups only", () => {
    const open = forkGroup({
      anchorEntryId: "1",
      id: "g1",
      state: "open",
      branches: [
        forkBranch("b1", { status: { kind: "done" }, canComplete: false }),
        forkBranch("b2"),
        forkBranch("b3"),
      ],
    });
    const cancelled = forkGroup({
      anchorEntryId: "1",
      id: "g2",
      state: "cancelled",
      branches: [forkBranch("b4")],
    });
    expect(openBranchCount([open, cancelled])).toBe(2);
    expect(openBranchCount([])).toBe(0);
  });
});

describe("ForkCountChip", () => {
  it("renders nothing without open branches", () => {
    const { container } = render(<ForkCountChip rootId="r1" count={0} />);
    expect(container).toBeEmptyDOMElement();
  });
});

describe("BuildButton", () => {
  it("is disabled and says why", () => {
    render(<BuildButton />);
    const build = screen.getByRole("button", { name: "Build" });
    expect(build).toBeDisabled();
    expect(build.parentElement).toHaveAccessibleDescription(
      "Build mode arrives with the build queue",
    );
  });
});
