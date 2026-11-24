import type { StatusView } from "@pi-canopy/shared/projects/status-view";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StatusCard } from "./status-card";

const STATUS: StatusView = {
  commit: "abc1234",
  env: "dev",
  running: 0,
  queued: 0,
  globalRunning: 0,
  globalCap: 2,
};

function modelRow(status: { data: StatusView | undefined; isError: boolean }): HTMLElement {
  render(
    <StatusCard projectName="canopy" onOpenSwitcher={() => {}} syncStatus="open" status={status} />,
  );
  const label = screen.getByText("Model", { selector: "dt" });
  const value = label.nextElementSibling;
  if (!(value instanceof HTMLElement)) throw new Error("Model row has no value");
  return value;
}

describe("StatusCard Model row (F31)", () => {
  it("shows the model `/status` reports", () => {
    const row = modelRow({
      data: { ...STATUS, model: { provider: "anthropic", id: "claude-project" } },
      isError: false,
    });
    expect(row).toHaveTextContent("claude-project");
  });

  it("says Global default only when `/status` sends no model", () => {
    expect(modelRow({ data: STATUS, isError: false })).toHaveTextContent("Global default");
  });

  it("says Unavailable when `/status` failed", () => {
    expect(modelRow({ data: undefined, isError: true })).toHaveTextContent("Unavailable");
  });
});
