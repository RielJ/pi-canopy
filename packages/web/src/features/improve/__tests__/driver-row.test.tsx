import { improveThread } from "@/mocks/improve-mock";
import { renderInProject, TEST_PROJECT_ID } from "@/test/project-router";
import { screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { chatRowOf } from "@/mocks/chat-row";
import { composerOf, threadHeader } from "@/mocks/thread-fixtures";
import { factsOf } from "@/features/chat/header/thread-facts";
import { idleComposer } from "@/mocks/row-builder";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { DriverRow as Row } from "../driver-row";
import { driverProgressText } from "../driver-trees";

/** The row for a chat-list fixture: its `ChatRow` and the facts its `thread.header` carries. */
function DriverRow({ thread }: { thread: ChatListItem }) {
  const facts = factsOf(threadHeader(thread.id, thread), composerOf(idleComposer(), thread));
  return <Row row={chatRowOf(thread)} facts={facts} />;
}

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

  it("lists each tree with its status, wait reason and links when there are several (multi-tree Grow FR-V2)", async () => {
    const progress = { done: 1, total: 4, needsYou: 0 };
    renderInProject(
      <DriverRow
        thread={improveThread({
          id: "d-5",
          rootId: ROOT,
          title: "Billing",
          status: { kind: "idle" },
          driver: {
            featureRootId: "root-api",
            waves: 2,
            autoWake: true,
            progress,
            featureStatus: "running",
            trees: [
              { rootId: "root-api", title: "API", status: "running", progress, waitsOn: [] },
              {
                rootId: "root-ui",
                title: "UI",
                status: "waiting",
                progress: { done: 0, total: 0, needsYou: 0 },
                waitsOn: [{ rootId: "root-api", title: "API" }],
              },
              {
                rootId: "root-docs",
                title: "Docs",
                status: "blocked",
                progress: { done: 0, total: 0, needsYou: 0 },
                waitsOn: [{ rootId: "root-old", title: "Old schema" }],
              },
            ],
          },
        })}
      />,
    );
    expect(await screen.findByText("Waiting for API")).toBeInTheDocument();
    expect(screen.getByText("Blocked: Old schema closed")).toBeInTheDocument();
    expect(screen.getByText("1/4 nodes done · 0 need you")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "UI graph" })).toHaveAttribute(
      "href",
      `/p/${TEST_PROJECT_ID}/r/root-ui`,
    );
    expect(screen.getByRole("link", { name: "Docs HEAD chat" })).toHaveAttribute(
      "href",
      `/p/${TEST_PROJECT_ID}/r/root-docs/t/root-docs`,
    );
    // The single-tree line-two links give way to the per-tree ones.
    expect(screen.queryByRole("link", { name: "Feature graph" })).not.toBeInTheDocument();
    expect(screen.queryByText("Feature: Running")).not.toBeInTheDocument();
  });
});
