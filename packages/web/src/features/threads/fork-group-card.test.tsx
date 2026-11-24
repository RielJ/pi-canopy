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
import { type BranchDetails, ForkGroupCard, type ForkGroupCardActions } from "./fork-group-card";
import { mockBranchDetails } from "./mock-branch-details";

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

function card(group: ForkGroupView, handlers: ForkGroupCardActions = actions()) {
  return <ForkGroupCard group={group} rootId="root-1" {...handlers} />;
}

describe("ForkGroupCard", () => {
  it("says how many branches settled, with the done count and one row per branch", async () => {
    await renderInRouter(card(openGroup));
    const region = screen.getByRole("region", { name: "Fork · 1/3 settled" });
    expect(within(region).getByText("1 complete")).toBeVisible();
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

  it("shows the In progress chip while an open group has nothing done", async () => {
    const group = forkGroup({ id: "g3", anchorEntryId: "4", branches: [forkBranch("b1")] });
    await renderInRouter(card(group));
    expect(screen.getByText("In progress")).toBeVisible();
  });

  it("renders no meta or Summary lines when the mock lookup is unset", async () => {
    expect(mockBranchDetails()).toEqual({});
    await renderInRouter(
      <ForkGroupCard group={openGroup} rootId="root-1" branchDetails={mockBranchDetails()} />,
    );
    expect(document.querySelector("[data-branch-meta]")).toBeNull();
    expect(screen.queryByText("Summary")).toBeNull();
    expect(screen.queryByText(/Waits on|Touched/)).toBeNull();
  });

  it("renders waits-on titles, touched paths past three as +N, and a closed Summary", async () => {
    const details: Record<string, BranchDetails> = {
      b2: {
        waitsOn: ["b1", "unknown"],
        touched: ["a.ts", "b.ts", "c.ts", "d.ts", "e.ts"],
        summary: "Router chosen.",
      },
      b3: { touched: ["notes.md"] },
    };
    await renderInRouter(
      <ForkGroupCard group={openGroup} rootId="root-1" branchDetails={details} />,
    );
    const rows = screen.getAllByRole("listitem");
    expect(
      within(rows[1]!).getByText("Waits on: Try TanStack Router · Touched: a.ts, b.ts, c.ts +2"),
    ).toBeVisible();
    expect(within(rows[2]!).getByText("Touched: notes.md")).toBeVisible();
    expect(within(rows[2]!).queryByText("Summary")).toBeNull();
    expect(within(rows[0]!).queryByText(/Touched/)).toBeNull();

    const summary = within(rows[1]!).getByText("Summary");
    expect(summary.closest("details")).not.toHaveAttribute("open");
    await userEvent.click(summary);
    expect(summary.closest("details")).toHaveAttribute("open");
    expect(within(rows[1]!).getByText("Router chosen.")).toBeVisible();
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

  it("shows Completing… while the summary turn runs, even before its run starts", async () => {
    const group = forkGroup({
      id: "gc",
      anchorEntryId: "4",
      branches: [
        forkBranch("b1", {
          title: "Summing up",
          status: { kind: "idle" },
          completion: { state: "running" },
        }),
      ],
    });
    await renderInRouter(card(group));
    const row = screen.getByRole("listitem");
    expect(within(row).getByText("Completing…")).toBeVisible();
    expect(within(row).queryByText("Idle")).toBeNull();
    expect(within(row).getByRole("button", { name: "Complete Summing up" })).toBeDisabled();
  });

  it("shows Summary failed with the error and a Retry that completes again", async () => {
    const failedBranch = forkBranch("b1", {
      title: "Summing up",
      status: { kind: "failed", reason: "no write_summary call" },
      completion: { state: "failed", error: "no write_summary call" },
    });
    const handlers = actions();
    await renderInRouter(
      card(forkGroup({ id: "gf", anchorEntryId: "4", branches: [failedBranch] }), handlers),
    );
    const row = screen.getByRole("listitem");
    const chip = within(row).getByText("Summary failed");
    expect(chip).toBeVisible();
    expect(chip.closest("[title]")).toHaveAttribute("title", "no write_summary call");
    expect(within(row).queryByRole("button", { name: "Complete Summing up" })).toBeNull();
    await userEvent.click(
      within(row).getByRole("button", { name: "Retry summary for Summing up" }),
    );
    expect(handlers.onComplete).toHaveBeenCalledWith(failedBranch);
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

  it("lists the first 8 of a long group plus later rows that need you or failed, then all on demand", async () => {
    const branches = Array.from({ length: 40 }, (_, i) =>
      forkBranch(`b${i + 1}`, {
        title: `Branch ${i + 1}`,
        status:
          i === 19
            ? { kind: "needs_you", cause: "ask_user" }
            : i === 33
              ? { kind: "failed", reason: "rate limited" }
              : { kind: "idle" },
      }),
    );
    await renderInRouter(card(forkGroup({ id: "g40", anchorEntryId: "4", branches })));
    const list = screen.getByRole("list", { name: "Branches" });
    const titles = () =>
      within(list)
        .getAllByRole("link")
        .map((link) => link.textContent);
    expect(titles()).toEqual([
      ...Array.from({ length: 8 }, (_, i) => `Branch ${i + 1}`),
      "Branch 20",
      "Branch 34",
    ]);

    const toggle = screen.getByRole("button", { name: "Show all 40" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    expect(titles()).toHaveLength(40);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    await userEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(titles()).toHaveLength(10);
  });

  it("lists every row of a group of 8 with no Show all control", async () => {
    const branches = Array.from({ length: 8 }, (_, i) => forkBranch(`b${i + 1}`));
    await renderInRouter(card(forkGroup({ id: "g8", anchorEntryId: "4", branches })));
    expect(
      within(screen.getByRole("list", { name: "Branches" })).getAllByRole("listitem"),
    ).toHaveLength(8);
    expect(screen.queryByRole("button", { name: /^Show / })).toBeNull();
  });

  it("gives Complete and Drop a 44px hit area below md without resizing the buttons", async () => {
    await renderInRouter(card(openGroup));
    for (const name of ["Complete Draft notes", "Drop Draft notes"]) {
      const button = screen.getByRole("button", { name });
      expect(button).toHaveClass(
        "relative",
        "max-md:after:absolute",
        "pointer-coarse:after:absolute",
      );
      expect(button.className).not.toMatch(/(^| )(h|size)-(10|11)( |$)/);
    }
    expect(screen.getByRole("button", { name: "Drop Draft notes" })).toHaveClass(
      "max-md:after:-inset-[9px]",
    );
    expect(screen.getByRole("button", { name: "Complete Draft notes" })).toHaveClass(
      "max-md:after:-inset-y-[9px]",
    );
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

  it("shows Splitting… while a split runs", async () => {
    await renderInRouter(card({ ...openGroup, split: { state: "running" } }));
    const region = screen.getByRole("region", { name: "Fork · 1/3 settled" });
    expect(within(region).getByText("Splitting…")).toHaveAttribute("role", "status");
    expect(within(region).queryByRole("button", { name: "Retry split" })).toBeNull();
  });

  it("shows a failed split's error, and Retry calls back with the group", async () => {
    const onRetrySplit = vi.fn<(group: ForkGroupView) => void>();
    const group: ForkGroupView = {
      ...openGroup,
      split: { state: "failed", error: "The splitter timed out.", requestId: "r1" },
    };
    await renderInRouter(card(group, { ...actions(), onRetrySplit }));
    expect(screen.getByRole("alert")).toHaveTextContent("Split failed: The splitter timed out.");
    await userEvent.click(screen.getByRole("button", { name: "Retry split" }));
    expect(onRetrySplit).toHaveBeenCalledWith(group);
  });

  it("disables Retry split while the retry is in flight", async () => {
    const group: ForkGroupView = {
      ...openGroup,
      split: { state: "failed", error: "The splitter timed out.", requestId: "r1" },
    };
    await renderInRouter(
      card(group, {
        ...actions(),
        onRetrySplit: vi.fn<(group: ForkGroupView) => void>(),
        retryingSplit: true,
      }),
    );
    expect(screen.getByRole("button", { name: "Retry split" })).toBeDisabled();
  });

  it("shows a failed split without Retry when there is no handler", async () => {
    await renderInRouter(
      <ForkGroupCard
        group={{ ...openGroup, split: { state: "failed", error: "Timed out.", requestId: "r1" } }}
        rootId="root-1"
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Split failed: Timed out.");
    expect(screen.queryByRole("button", { name: "Retry split" })).toBeNull();
  });
});
