import { forkBranch, forkGroup } from "@/mocks/fork-fixtures";
import type { ForkBranchView, ForkGroupView } from "@pi-canopy/shared";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { ForkGroupCard } from "./fork-group-card";

/** The card links into the app, so it renders inside a router. */
async function renderInRouter(ui: ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => ui }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
  await screen.findByRole("region");
}

const openGroup = forkGroup({
  id: "g1",
  anchorEntryId: "4",
  branches: [
    forkBranch("b1", { title: "Try TanStack Router", status: { kind: "done" } }),
    forkBranch("b2", {
      title: "Try React Router",
      status: { kind: "needs_you", cause: "turn_finished" },
    }),
    forkBranch("b3", { title: "Draft notes", status: { kind: "ready" }, canComplete: false }),
  ],
});

function actions() {
  return {
    onComplete: vi.fn<(branch: ForkBranchView) => void>(),
    onDrop: vi.fn<(branch: ForkBranchView) => void>(),
    onAddBranch: vi.fn<(group: ForkGroupView) => void>(),
    onCancelFork: vi.fn<(group: ForkGroupView) => void>(),
  };
}

function card(group: ForkGroupView, handlers = actions()) {
  return <ForkGroupCard group={group} rootId="root-1" {...handlers} />;
}

describe("ForkGroupCard", () => {
  it("says how many branches settled, with the state chip and one row per branch", async () => {
    await renderInRouter(card(openGroup));
    const region = screen.getByRole("region", { name: "Fork · 1/3 settled" });
    expect(within(region).getByText("In progress")).toBeVisible();
    const rows = within(region).getAllByRole("listitem");
    expect(rows.map((row) => within(row).getByRole("link").textContent)).toEqual([
      "Try TanStack Router",
      "Try React Router",
      "Draft notes",
    ]);
    expect(within(rows[1]!).getByText("Needs you")).toBeVisible();
    expect(within(rows[0]!).getByRole("link")).toHaveAttribute("href", "/r/root-1/t/b1");
    expect(within(region).getByRole("link", { name: "Graph" })).toHaveAttribute(
      "href",
      "/r/root-1",
    );
  });

  it("enables Complete only where the server allows it, and drops it from settled rows", async () => {
    const handlers = actions();
    await renderInRouter(card(openGroup, handlers));
    expect(screen.queryByRole("button", { name: "Complete Try TanStack Router" })).toBeNull();
    expect(screen.getByRole("button", { name: "Complete Draft notes" })).toBeDisabled();

    const complete = screen.getByRole("button", { name: "Complete Try React Router" });
    expect(complete).toBeEnabled();
    await userEvent.click(complete);
    expect(handlers.onComplete).toHaveBeenCalledWith(openGroup.branches[1]);
  });

  it("offers Drop on unsettled rows only", async () => {
    const handlers = actions();
    await renderInRouter(card(openGroup, handlers));
    expect(screen.queryByRole("button", { name: "Drop Try TanStack Router" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Drop Draft notes" }));
    expect(handlers.onDrop).toHaveBeenCalledWith(openGroup.branches[2]);
  });

  it("offers Add branch and Cancel fork while the group is open", async () => {
    const handlers = actions();
    await renderInRouter(card(openGroup, handlers));
    await userEvent.click(screen.getByRole("button", { name: "Add branch" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancel fork" }));
    expect(handlers.onAddBranch).toHaveBeenCalledWith(openGroup);
    expect(handlers.onCancelFork).toHaveBeenCalledWith(openGroup);
  });

  it.each(["settled", "cancelled"] as const)(
    "hides Add branch and Cancel fork when %s",
    async (state) => {
      const group = forkGroup({
        id: "g2",
        anchorEntryId: "4",
        state,
        branches: [forkBranch("b1", { status: { kind: "dropped" }, canComplete: false })],
      });
      await renderInRouter(card(group));
      expect(screen.getByRole("region", { name: "Fork · 1/1 settled" })).toBeVisible();
      expect(screen.getByText(state === "settled" ? "Settled" : "Cancelled")).toBeVisible();
      expect(screen.queryByRole("button", { name: "Add branch" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Cancel fork" })).toBeNull();
      expect(screen.getByRole("link", { name: "Graph" })).toBeVisible();
    },
  );
});
