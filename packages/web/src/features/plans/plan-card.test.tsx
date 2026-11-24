import { launchPlan, pendingPlan } from "@/mocks/plans-mock";
import type { PlanView } from "@pi-canopy/shared/api/views";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { branchCount, dependencyLabel, PlanCard } from "./plan-card";

/** The launched card links into the app, so it renders inside a router. */
async function renderInRouter(ui: ReactNode) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => ui }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(<RouterProvider router={router} />);
  return screen.findByRole("region", { name: "Plan" });
}

describe("branchCount", () => {
  it("uses the right plural", () => {
    expect(branchCount(1)).toBe("1 branch");
    expect(branchCount(3)).toBe("3 branches");
  });
});

describe("dependencyLabel", () => {
  const branches = [{ key: "b1", title: "Schema" }];
  it("names a plan branch by title and a thread by short id and title", () => {
    expect(dependencyLabel({ kind: "branch", key: "b1" }, branches)).toBe("Schema");
    expect(
      dependencyLabel(
        { kind: "thread", threadId: "t", shortId: "a1b2", title: "Auth refactor" },
        branches,
      ),
    ).toBe("#a1b2 Auth refactor");
  });
  it("says a deleted thread is deleted", () => {
    expect(
      dependencyLabel({ kind: "thread", threadId: "t", shortId: null, title: null }, branches),
    ).toBe("deleted thread");
  });
});

describe("PlanCard", () => {
  it("shows each pending branch with its brief, mode, dependencies and tags", async () => {
    const card = await renderInRouter(<PlanCard plan={pendingPlan()} />);
    expect(card.id).toBe("plan-plan-1");
    expect(within(card).getByText("Plan · 3 branches")).toBeTruthy();
    const headings = within(card).getAllByRole("heading", { level: 4 });
    expect(headings.map((h) => h.textContent)).toEqual([
      "Schema and migration",
      "Plan card UI",
      "Wire Launch to the server",
    ]);
    expect(within(card).getByText("After Schema and migration")).toBeTruthy();
    expect(within(card).getByText("After #a1b2 Auth refactor")).toBeTruthy();
    expect(within(card).getByText("#web")).toBeTruthy();
    expect(within(card).getAllByText("build")).toHaveLength(2);
  });

  it("collapses a discarded plan to one line", async () => {
    const plan: PlanView = { ...pendingPlan(), state: "discarded" };
    const card = await renderInRouter(<PlanCard plan={plan} />);
    expect(within(card).getByText("Plan discarded (3 branches)")).toBeTruthy();
    expect(within(card).queryByRole("heading", { level: 4 })).toBeNull();
  });

  it("lists a launched plan's branches as links to their chats with a status chip", async () => {
    const card = await renderInRouter(<PlanCard plan={launchPlan(pendingPlan())} />);
    expect(within(card).getByText("Launched 3 branches")).toBeTruthy();
    const links = within(card).getAllByRole("link");
    expect(links).toHaveLength(3);
    expect(links[0]?.getAttribute("href")).toBe("/r/thread-1/t/plan-1-b1");
  });
});
