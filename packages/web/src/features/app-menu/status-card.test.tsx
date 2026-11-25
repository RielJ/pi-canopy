import type { StatusView } from "@pi-canopy/shared/projects/status-view";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StatusCard, type StatusCardProps } from "./status-card";

const STATUS: StatusView = {
  commit: "abc1234",
  env: "dev",
  running: 0,
  queued: 0,
  globalRunning: 0,
  globalCap: 2,
};

const NOW = Date.parse("2026-11-25T06:30:00Z");

function row(label: string, status: StatusCardProps["status"]): HTMLElement {
  render(
    <StatusCard projectName="canopy" onOpenSwitcher={() => {}} syncStatus="open" status={status} />,
  );
  const dt = screen.getByText(label, { selector: "dt" });
  const value = dt.nextElementSibling;
  if (!(value instanceof HTMLElement)) throw new Error(`${label} row has no value`);
  return value;
}

describe("StatusCard Model row (F31)", () => {
  it("shows the model `/status` reports", () => {
    const value = row("Model", {
      data: { ...STATUS, model: { provider: "anthropic", id: "claude-project" } },
      isError: false,
      dataUpdatedAt: NOW,
    });
    expect(value).toHaveTextContent("claude-project");
  });

  it("says Global default only when `/status` sends no model", () => {
    expect(row("Model", { data: STATUS, isError: false, dataUpdatedAt: NOW })).toHaveTextContent(
      "Global default",
    );
  });

  it("says Unavailable when `/status` failed", () => {
    expect(row("Model", { data: undefined, isError: true, dataUpdatedAt: 0 })).toHaveTextContent(
      "Unavailable",
    );
  });
});

describe("StatusCard Version row", () => {
  it("shows the release's short sha and how long ago it was built, full time in the title", () => {
    const sha = "0f3131e8a2b4c6d8e0f1a2b3c4d5e6f708192a3b";
    const value = row("Version", {
      data: { ...STATUS, commit: "0f3131e", release: { sha, builtAt: "2026-11-25T04:24:21Z" } },
      isError: false,
      dataUpdatedAt: NOW,
    });
    expect(value).toHaveTextContent("0f3131e · updated 2 h ago");
    expect(value.querySelector("[title]")?.getAttribute("title")).toContain(sha);
  });

  it("says just now for a release built under a minute ago", () => {
    const value = row("Version", {
      data: { ...STATUS, release: { sha: "0f3131e8", builtAt: "2026-11-25T06:29:30Z" } },
      isError: false,
      dataUpdatedAt: NOW,
    });
    expect(value).toHaveTextContent("0f3131e · updated just now");
  });

  it("shows the plain commit in a dev checkout (no release)", () => {
    const value = row("Version", {
      data: { ...STATUS, release: null },
      isError: false,
      dataUpdatedAt: NOW,
    });
    expect(value).toHaveTextContent(/^abc1234$/);
    expect(value.querySelector("[title]")).toBeNull();
  });
});
