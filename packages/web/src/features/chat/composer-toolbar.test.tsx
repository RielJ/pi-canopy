import { forkBranch, forkGroup } from "@/mocks/fork-fixtures";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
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
    const { container } = render(<ForkCountChip count={0} onOpen={() => {}} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("is a button that hands itself to onOpen", async () => {
    const onOpen = vi.fn<(chip: HTMLElement) => void>();
    render(<ForkCountChip count={2} onOpen={onOpen} />);
    const chip = screen.getByRole("button", { name: "2 open branches: show lineage" });
    await userEvent.click(chip);
    expect(onOpen).toHaveBeenCalledWith(chip);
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
