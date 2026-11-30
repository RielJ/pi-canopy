import { improveThread } from "@/mocks/improve-mock";
import { renderInProject, TEST_PROJECT_ID } from "@/test/project-router";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { DriverRow, driverProgressText } from "./driver-row";

const ROOT = "improve-root";

describe("driverProgressText", () => {
  it("reads done of total, then how many need you", () => {
    expect(driverProgressText({ done: 3, total: 7, needsYou: 1 })).toBe(
      "3/7 nodes done · 1 need you",
    );
  });
});

describe("DriverRow", () => {
  it("shows progress and links the feature root graph once launched", async () => {
    renderInProject(
      <DriverRow
        thread={improveThread({
          id: "d-1",
          rootId: ROOT,
          title: "Token counts",
          status: { kind: "building" },
          driver: {
            featureRootId: "root-feat",
            waves: 1,
            autoWake: true,
            progress: { done: 3, total: 7, needsYou: 1 },
          },
        })}
      />,
    );
    expect(await screen.findByText("3/7 nodes done · 1 need you")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Feature graph" })).toHaveAttribute(
      "href",
      `/p/${TEST_PROJECT_ID}/r/root-feat`,
    );
    expect(screen.getByRole("link", { name: "Token counts" })).toHaveAttribute(
      "href",
      `/p/${TEST_PROJECT_ID}/improve/t/d-1`,
    );
    expect(screen.getByText("Building")).toBeInTheDocument();
    expect(screen.queryByText("Auto-wake paused")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "HEAD chat" })).not.toBeInTheDocument();
  });

  it("shows a HEAD-led feature's status and links its HEAD chat (thread-structure FR-D1)", async () => {
    renderInProject(
      <DriverRow
        thread={improveThread({
          id: "d-4",
          rootId: ROOT,
          title: "Dark mode",
          status: { kind: "idle" },
          driver: {
            featureRootId: "root-feat",
            waves: 1,
            autoWake: true,
            progress: { done: 1, total: 2, needsYou: 1 },
            featureStatus: "needs_you",
          },
        })}
      />,
    );
    expect(await screen.findByText("Feature: Your turn")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "HEAD chat" })).toHaveAttribute(
      "href",
      `/p/${TEST_PROJECT_ID}/r/root-feat/t/root-feat`,
    );
  });

  it("shows Needs you, not the thread's own status, while a completion waits to be confirmed", async () => {
    renderInProject(
      <DriverRow
        thread={improveThread({
          id: "d-3",
          rootId: ROOT,
          title: "Paste screenshots",
          status: { kind: "idle" },
          pendingCompletion: { summary: "Screenshots paste into the composer." },
        })}
      />,
    );
    expect(await screen.findByText("Confirm feature complete")).toBeInTheDocument();
    expect(screen.getByText("Your turn")).toBeInTheDocument();
    expect(screen.queryByText("Idle")).not.toBeInTheDocument();
  });

  it("before Launch shows no progress or graph link; says when auto-wake is paused", async () => {
    renderInProject(
      <DriverRow
        thread={improveThread({
          id: "d-2",
          rootId: ROOT,
          title: "Shortcut",
          driver: { waves: 0, autoWake: false },
        })}
      />,
    );
    expect(await screen.findByText("Auto-wake paused")).toBeInTheDocument();
    expect(screen.queryByText(/nodes done/)).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Feature graph" })).not.toBeInTheDocument();
  });
});
