import { createMockApi } from "@/mocks/handlers";
import { pendingPlan } from "@/mocks/plans-mock";
import type { PendingPlanView } from "@pi-canopy/shared/api/views";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlanEditor } from "./plan-editor";

vi.mock("sonner", () => ({
  toast: { error: vi.fn<(message: string) => void>(), info: vi.fn<(message: string) => void>() },
}));

let server: SetupServer | undefined;
beforeEach(() => {
  // Radix Checkbox measures itself; jsdom has no ResizeObserver.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  server?.close();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function pending(): PendingPlanView {
  const plan = pendingPlan();
  if (plan.state !== "pending") throw new Error("fixture is not pending");
  return plan;
}

const THREADS = [
  { id: "thread-2", title: "Auth refactor", shortId: "a1b2" },
  { id: "thread-3", title: "Docs pass", shortId: "c3d4" },
];

function setup() {
  const plan = pending();
  const mock = createMockApi({ signedIn: true, threadPlans: { [plan.threadId]: [plan] } });
  server = setupServer(...mock.handlers);
  server.listen({ onUnhandledFrame: "error" });
  const onClose = vi.fn<() => void>();
  render(
    <QueryClientProvider client={new QueryClient()}>
      <PlanEditor plan={plan} threads={THREADS} onClose={onClose} />
    </QueryClientProvider>,
  );
  const saved = () => mock.state.threadPlans[plan.threadId]?.[0];
  return { onClose, saved };
}

const branchSet = (n: number) => screen.getByRole("group", { name: `Branch ${n}` });

describe("PlanEditor", () => {
  it("disables Save and keeps Launch enabled until something changes", () => {
    setup();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Launch 3 branches" })).toBeEnabled();
  });

  it("disables Launch while the draft has unsaved changes", async () => {
    setup();
    const title = within(branchSet(1)).getByLabelText("Title");
    await userEvent.type(title, " v2");
    expect(screen.getByRole("button", { name: "Launch 3 branches" })).toBeDisabled();
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  });

  it("saves edits to title, mode, tags and a thread dependency", async () => {
    const { onClose, saved } = setup();
    const first = within(branchSet(1));
    await userEvent.clear(first.getByLabelText("Title"));
    await userEvent.type(first.getByLabelText("Title"), "Schema only");
    await userEvent.click(first.getByRole("radio", { name: "Build" }));
    await userEvent.type(first.getByLabelText("Tags"), ", Db");
    await userEvent.click(first.getByRole("checkbox", { name: "#c3d4 Docs pass" }));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const branch = saved()?.branches[0];
    expect(branch).toMatchObject({ title: "Schema only", mode: "build" });
    expect(branch?.tags).toContain("db");
    expect(branch?.dependsOn).toContainEqual(
      expect.objectContaining({ kind: "thread", threadId: "thread-3" }),
    );
  });

  it("adds and removes branches, dropping dependencies on a removed one", async () => {
    const { onClose, saved } = setup();
    await userEvent.click(within(branchSet(1)).getByRole("button", { name: "Remove branch 1" }));
    await userEvent.click(screen.getByRole("button", { name: "Add branch" }));
    const added = within(branchSet(3));
    await userEvent.type(added.getByLabelText("Title"), "Ship it");
    await userEvent.type(added.getByLabelText("Brief"), "Release notes.");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const branches = saved()?.branches ?? [];
    expect(branches.map((branch) => branch.title)).toEqual([
      "Plan card UI",
      "Wire Launch to the server",
      "Ship it",
    ]);
    expect(branches[1]?.dependsOn.some((dep) => dep.kind === "branch")).toBe(false);
  });

  it("shows schema errors and does not save an invalid plan", async () => {
    const { onClose } = setup();
    await userEvent.clear(within(branchSet(2)).getByLabelText("Brief"));
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/^Branch 2 brief:/)).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("Cancel closes without saving", async () => {
    const { onClose, saved } = setup();
    await userEvent.type(within(branchSet(1)).getByLabelText("Title"), " v2");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
    expect(saved()?.branches[0]?.title).toBe("Schema and migration");
  });
});
