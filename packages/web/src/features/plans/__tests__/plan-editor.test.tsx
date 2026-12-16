import { createMockApi } from "@/mocks/handlers";
import { pendingPlan, planBranch } from "@/mocks/plans-mock";
import { UpdatePlanRequestSchema } from "@pi-canopy/shared/contract/plans/plan-view";
import type { PendingPlanView } from "@pi-canopy/shared/contract/plans/plan-view";
import type { PlanBranchInput } from "@pi-canopy/shared/contract/plans/plan";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PlanEditor } from "../plan-editor";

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

function pending(branches?: PendingPlanView["branches"]): PendingPlanView {
  const plan = pendingPlan(branches === undefined ? {} : { branches });
  if (plan.state !== "pending") throw new Error("fixture is not pending");
  return plan;
}

const THREADS = [
  { id: "thread-2", title: "Auth refactor", shortId: "a1b2" },
  { id: "thread-3", title: "Docs pass", shortId: "c3d4" },
];

function setup(plan = pending()) {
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
  const bodies: unknown[] = [];
  server.events.on("request:start", async ({ request }) => {
    if (request.method === "PUT") bodies.push(await request.clone().json());
  });
  return { onClose, saved, bodies };
}

const branchSet = (n: number) => screen.getByRole("group", { name: `Branch ${n}` });

describe("PlanEditor", () => {
  it("adds a branch past the recommended 20 and says so, without blocking", async () => {
    setup(
      pending(
        Array.from({ length: 20 }, (_, i) =>
          planBranch({ key: `b${i}`, title: `Node ${i}`, mode: "discuss" }),
        ),
      ),
    );
    expect(screen.queryByRole("note")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Add branch" }));
    expect(screen.getByRole("group", { name: "Branch 21" })).toBeInTheDocument();
    expect(screen.getByRole("note")).toHaveTextContent(
      /^21 nodes is more than the 20 we recommend/,
    );
    expect(screen.getByRole("button", { name: "Add branch" })).toBeEnabled();
  });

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
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const branch = saved()?.branches[0];
    expect(branch).toMatchObject({ title: "Schema only", mode: "build" });
    expect(branch?.tags).toContain("db");
  });

  it("FR-P6: lists only a branch's stored dependencies, which can be unticked but not added", async () => {
    const { onClose, saved } = setup();
    expect(within(branchSet(1)).queryByRole("group", { name: "Starts after" })).toBeNull();
    const third = within(branchSet(3));
    expect(third.getAllByRole("checkbox")).toHaveLength(2);
    expect(third.queryByRole("checkbox", { name: "#c3d4 Docs pass" })).toBeNull();
    await userEvent.click(third.getByRole("checkbox", { name: "#a1b2 Auth refactor" }));
    // Unticked, it stays listed so it can be ticked back before saving.
    expect(third.getByRole("checkbox", { name: "#a1b2 Auth refactor" })).not.toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(saved()?.branches[2]?.dependsOn).toEqual([
      expect.objectContaining({ kind: "branch", key: "b1" }),
    ]);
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

  it("F52: keeps each branch's parent, skills, runFirst, extensions and bar through edit and save", async () => {
    const branches = [
      planBranch({
        key: "b1",
        title: "Under a thread",
        // A discuss sub-head: only the HEAD or a discuss node may have children (FR-P1).
        mode: "discuss",
        parent: { kind: "thread", threadId: "thread-2", title: "Auth refactor" },
        skills: ["tdd", "design"],
        runFirst: ["tdd"],
        extensions: ["npm:pi-lens"],
        review: true,
      }),
      planBranch({
        key: "b2",
        title: "Under b1",
        parent: { kind: "branch", key: "b1" },
        accept: ["pnpm test"],
        acceptManual: [{ bar: "reads well", needsYou: false }],
      }),
      planBranch({ key: "b3", title: "Under HEAD", parent: { kind: "head" }, skills: [] }),
    ];
    const { onClose, saved, bodies } = setup({ ...pending(), branches });
    await userEvent.type(within(branchSet(2)).getByLabelText("Title"), " v2");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const sent = UpdatePlanRequestSchema.parse(bodies[0]).branches;
    const kept = ({
      key,
      parent,
      skills,
      runFirst,
      extensions,
      accept,
      acceptManual,
      review,
    }: PlanBranchInput) => ({
      key,
      parent,
      skills,
      runFirst,
      extensions,
      accept,
      acceptManual,
      review,
    });
    expect(sent.map(kept)).toEqual(branches.map(kept));
    expect(saved()?.branches.map(kept)).toEqual(branches.map(kept));
    expect(sent[1]?.title).toBe("Under b1 v2");
  });

  it("Cancel closes without saving", async () => {
    const { onClose, saved } = setup();
    await userEvent.type(within(branchSet(1)).getByLabelText("Title"), " v2");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalled();
    expect(saved()?.branches[0]?.title).toBe("Schema and migration");
  });
});
