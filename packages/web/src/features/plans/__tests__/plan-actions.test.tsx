import { SyncProvider } from "@/features/sync/sync-provider";
import { sampleData } from "@/mocks/fixtures";
import { graphNode } from "@/mocks/graph-mock";
import { createMockApi, type MockApiOptions } from "@/mocks/handlers";
import { launchPlan, pendingPlan, planBranch } from "@/mocks/plans-mock";
import type { PlanView } from "@pi-canopy/shared/contract/plans/plan-view";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { launchLabel } from "../launch-button";
import { dependencyThreads, PlanCardWithActions, replanMessage } from "../plan-actions";

vi.mock("sonner", () => ({
  toast: { error: vi.fn<(message: string) => void>(), info: vi.fn<(message: string) => void>() },
}));

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  vi.clearAllMocks();
});

function setup(plan: PlanView, options: Pick<MockApiOptions, "scenario"> = {}) {
  const mock = createMockApi({
    signedIn: true,
    threadPlans: { [plan.threadId]: [plan] },
    ...options,
  });
  server = setupServer(...mock.handlers);
  server.listen({ onUnhandledFrame: "error" });
  return mock;
}

async function renderCard(ui: ReactNode, client = new QueryClient()) {
  const router = createRouter({
    routeTree: createRootRoute({ component: () => ui }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole("region", { name: "Plan" });
}

const current = (mock: ReturnType<typeof setup>) => mock.state.threadPlans["thread-1"]?.[0];

describe("launchLabel", () => {
  it("uses the right plural", () => {
    expect(launchLabel(1)).toBe("Launch 1 branch");
    expect(launchLabel(2)).toBe("Launch 2 branches");
    expect(launchLabel(2, true)).toBe("Launch anyway");
  });
});

describe("dependencyThreads", () => {
  it("leaves out the thread that proposed the plan", () => {
    const nodes = [graphNode("thread-1"), graphNode("thread-2"), graphNode("thread-3")];
    expect(dependencyThreads(nodes, "thread-1").map((thread) => thread.id)).toEqual([
      "thread-2",
      "thread-3",
    ]);
  });

  it("keeps archived and dropped threads, as the server's Launch check does", () => {
    const nodes = [
      graphNode("thread-2", { archived: true }),
      graphNode("thread-3", { lifecycle: "dropped" }),
    ];
    expect(dependencyThreads(nodes, "thread-1").map((thread) => thread.id)).toEqual([
      "thread-2",
      "thread-3",
    ]);
  });
});

describe("PlanCardWithActions", () => {
  it("launches a pending plan", async () => {
    const mock = setup(pendingPlan());
    await renderCard(<PlanCardWithActions plan={pendingPlan()} />);
    await userEvent.click(screen.getByRole("button", { name: "Launch 3 branches" }));
    await waitFor(() => expect(current(mock)?.state).toBe("launched"));
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("refetches the roots list after a launch, which can promote a new root", async () => {
    setup(pendingPlan());
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await renderCard(<PlanCardWithActions plan={pendingPlan()} />, client);
    await userEvent.click(screen.getByRole("button", { name: "Launch 3 branches" }));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["roots"] }));
  });

  it("runs a deterministic demo effect once when a pending plan launches", async () => {
    const afterPlanLaunch = vi.fn<(plan: PlanView) => void>();
    const plan = pendingPlan();
    setup(plan, { scenario: { afterPlanLaunch } });
    await renderCard(<PlanCardWithActions plan={plan} />);

    await userEvent.click(screen.getByRole("button", { name: "Launch 3 branches" }));

    await waitFor(() => expect(afterPlanLaunch).toHaveBeenCalledTimes(1));
    expect(afterPlanLaunch.mock.calls[0]?.[0].state).toBe("launched");
  });

  describe("a plan that breaks a recommendation (W12.6)", () => {
    const warnings = [
      '"Branch a" needs accept commands or acceptManual: true',
      "HEAD would have 6 build nodes directly under it; at most 5, so group them under a sub-head",
    ];
    const warned = (): PlanView => {
      const plan = pendingPlan();
      if (plan.state !== "pending") throw new Error("pendingPlan() is not pending");
      return { ...plan, warnings };
    };

    it("lists the warnings and launches anyway with them confirmed", async () => {
      const mock = setup(warned());
      await renderCard(<PlanCardWithActions plan={warned()} />);
      const section = screen.getByRole("region", { name: "Plan warnings" });
      expect(within(section).getByText("This plan breaks 2 recommendations")).toBeVisible();
      expect(
        within(section)
          .getAllByRole("listitem")
          .map((li) => li.textContent),
      ).toEqual(warnings);
      expect(screen.queryByRole("button", { name: "Launch 3 branches" })).toBeNull();

      await userEvent.click(screen.getByRole("button", { name: "Launch anyway" }));

      // The mock refuses a Launch that leaves out a warning, as the server does.
      await waitFor(() => expect(current(mock)?.state).toBe("launched"));
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("Replan sends the warnings back to the thread and leaves the plan unlaunched", async () => {
      const mock = setup(warned());
      await renderCard(<PlanCardWithActions plan={warned()} />);

      await userEvent.click(screen.getByRole("button", { name: "Replan" }));

      await waitFor(() => expect(mock.state.sentMessages).toHaveLength(1));
      expect(mock.state.sentMessages[0]).toMatchObject({
        threadId: "thread-1",
        text: replanMessage(warnings),
      });
      expect(current(mock)?.state).toBe("pending");
    });

    it("shows no warnings and no Replan for a plan without warnings", async () => {
      setup(pendingPlan());
      await renderCard(<PlanCardWithActions plan={pendingPlan()} />);
      expect(screen.queryByRole("region", { name: "Plan warnings" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Replan" })).toBeNull();
    });
  });

  it("discards a pending plan", async () => {
    const mock = setup(pendingPlan());
    await renderCard(<PlanCardWithActions plan={pendingPlan()} />);
    await userEvent.click(screen.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(current(mock)?.state).toBe("discarded"));
  });

  it("restores a discarded plan", async () => {
    const discarded: PlanView = { ...pendingPlan(), state: "discarded" };
    const mock = setup(discarded);
    await renderCard(<PlanCardWithActions plan={discarded} />);
    await userEvent.click(screen.getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(current(mock)?.state).toBe("pending"));
  });

  it("treats a Launch from another tab after the first as launched, not an error", async () => {
    // Launched elsewhere with another requestId; this tab still shows the pending card.
    setup(launchPlan(pendingPlan()));
    await renderCard(<PlanCardWithActions plan={pendingPlan()} />);
    await userEvent.click(screen.getByRole("button", { name: "Launch 3 branches" }));
    await waitFor(() => expect(toast.info).toHaveBeenCalledWith("This plan was already launched"));
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe("a thread parent outside a root route (F48)", () => {
  const parentRow = (branch: string) =>
    within(screen.getByRole("heading", { level: 3, name: branch }).closest("li")!);

  it("reads the parent's title from the thread list when the graph lacks it", async () => {
    const plan = pendingPlan({
      branches: [
        planBranch({ key: "b1", parent: { kind: "thread", threadId: "t-auth" } }),
        planBranch({ key: "b2", parent: { kind: "thread", threadId: "t-gone" } }),
      ],
    });
    // The sample threads, but no graph for the plan's thread: the route has no root.
    await renderOutsideRoot(plan, { withThreads: true });

    expect(
      await parentRow("Branch b1").findByText("Cookie sessions with better-auth one-time tokens"),
    ).toBeInTheDocument();
    // A thread neither source knows (deleted, or another project's) keeps the fallback.
    expect(parentRow("Branch b2").getByText("another thread")).toBeInTheDocument();
  });

  it("shows the title stored in the plan with no graph and no thread list", async () => {
    const plan = pendingPlan({
      branches: [
        planBranch({
          key: "b1",
          parent: { kind: "thread", threadId: "t-other-project", title: "Billing export" },
        }),
      ],
    });
    await renderOutsideRoot(plan, { withThreads: false });

    expect(parentRow("Branch b1").getByText("Billing export")).toBeInTheDocument();
    expect(screen.queryByText("another thread")).not.toBeInTheDocument();
  });
});

/** The card outside a root route (no graph), with or without the sample thread list. */
async function renderOutsideRoot(plan: PlanView, { withThreads }: { withThreads: boolean }) {
  const mock = createMockApi({
    signedIn: true,
    ...(withThreads ? sampleData(Date.now()) : {}),
    threadPlans: { [plan.threadId]: [plan] },
  });
  server = setupServer(...mock.handlers);
  server.listen({ onUnhandledFrame: "error" });

  const router = createRouter({
    routeTree: createRootRoute({ component: () => <PlanCardWithActions plan={plan} /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <SyncProvider>
        <RouterProvider router={router} />
      </SyncProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole("region", { name: "Plan" });
}
