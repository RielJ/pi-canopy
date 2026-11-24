import { forkBranch, forkGroup } from "@/mocks/fork-fixtures";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { ComposerActionsContext } from "./composer-actions";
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
  it("calls build on click", async () => {
    const build = vi.fn<() => void>();
    render(
      <ComposerActionsContext value={{ build, sending: false, building: false }}>
        <BuildButton />
      </ComposerActionsContext>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Build" }));
    expect(build).toHaveBeenCalledOnce();
  });

  it("is disabled while any send is in flight", () => {
    render(
      <ComposerActionsContext value={{ build: () => {}, sending: true, building: false }}>
        <BuildButton />
      </ComposerActionsContext>,
    );
    expect(screen.getByRole("button", { name: "Build" })).toBeDisabled();
  });

  it("renders nothing outside a composer", () => {
    const { container } = render(<BuildButton />);
    expect(container).toBeEmptyDOMElement();
  });
});
