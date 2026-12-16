import { forkBranch, forkGroup } from "@/mocks/fork-fixtures";
import type { ForkBranchView } from "@pi-canopy/shared/contract/cards/fork-group";
import type { ForkGroupView } from "@pi-canopy/shared/contract/cards/fork-group";
import { renderInProject, TEST_PROJECT_ID, testThreadHref } from "@/test/project-router";
import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import { ForkGroupCard, type ForkGroupCardActions } from "../fork-group-card";

/** The card links into the app, so it renders inside a router. */
async function renderInRouter(ui: ReactNode) {
  renderInProject(ui);
  await screen.findByRole("region");
}

const openGroup = forkGroup({
  id: "g1",
  anchorKey: "a4",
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
    expect(within(rows[1]!).getByText("Your turn")).toBeVisible();
    expect(within(rows[0]!).getByRole("link")).toHaveAttribute(
      "href",
      testThreadHref("root-1", "b1"),
    );
    expect(within(region).getByRole("link", { name: "Canopy" })).toHaveAttribute(
      "href",
      `/p/${TEST_PROJECT_ID}/r/root-1`,
    );
  });

  it("folds to its header and the rows that need you, and remembers the fold", async () => {
    const user = userEvent.setup();
    renderInProject(card(openGroup));
    const region = await screen.findByRole("region", { name: "Fork · 1/3 settled" });
    await user.click(within(region).getByRole("button", { name: "Hide fork details" }));
    const rows = within(region).getAllByRole("listitem");
    expect(rows.map((row) => within(row).getByRole("link").textContent)).toEqual([
      "Try React Router",
    ]);
    expect(within(region).queryByRole("button", { name: "Add branch" })).toBeNull();
    expect(within(region).getByText("1 complete")).toBeVisible();
    cleanup();

    await renderInRouter(card(openGroup));
    const again = screen.getByRole("region", { name: "Fork · 1/3 settled" });
    const show = within(again).getByRole("button", { name: "Show fork details" });
    expect(show).toHaveAttribute("aria-expanded", "false");
    await user.click(show);
    expect(within(again).getAllByRole("listitem")).toHaveLength(3);
    expect(within(again).getByRole("button", { name: "Add branch" })).toBeVisible();
  });

  it("shows the In progress chip while an open group has nothing done", async () => {
    const group = forkGroup({ id: "g3", anchorKey: "a4", branches: [forkBranch("b1")] });
    await renderInRouter(card(group));
    expect(screen.getByText("In progress")).toBeVisible();
  });

  it("renders no meta or Summary lines when the branches carry neither", async () => {
    await renderInRouter(card(openGroup));
    expect(document.querySelector("[data-branch-meta]")).toBeNull();
    expect(screen.queryByText("Summary")).toBeNull();
    expect(screen.queryByText(/Waits on/)).toBeNull();
  });

  it("links a dropped branch to the fresh branch that replaced it (FR-R4)", async () => {
    const group = forkGroup({
      id: "gr",
      anchorKey: "a4",
      branches: [
        forkBranch("b1", {
          title: "Wire the API",
          status: { kind: "dropped" },
          replacedBy: { id: "b2", title: "Wire the API again" },
        }),
        forkBranch("b2", { title: "Wire the API again" }),
      ],
    });
    await renderInRouter(card(group));
    const rows = screen.getAllByRole("listitem");
    expect(within(rows[0]!).getByText(/Replaced by/)).toBeVisible();
    expect(within(rows[0]!).getByRole("link", { name: "Wire the API again" })).toHaveAttribute(
      "href",
      testThreadHref("root-1", "b2"),
    );
    expect(within(rows[1]!).queryByText(/Replaced by/)).toBeNull();
  });

  it("renders Waits on from waitsOn, in order, and a closed Summary from summary", async () => {
    const group = forkGroup({
      id: "gw",
      anchorKey: "a4",
      branches: [
        forkBranch("b1", {
          title: "Pick a router",
          status: { kind: "done" },
          summary: "Router chosen.",
        }),
        forkBranch("b2", {
          title: "Build the list",
          waitsOn: [
            { id: "b1", title: "Pick a router" },
            { id: "x9", title: "A thread in another group" },
          ],
        }),
        forkBranch("b3", { title: "Blank summary", status: { kind: "done" }, summary: "  " }),
      ],
    });
    await renderInRouter(card(group));
    const rows = screen.getAllByRole("listitem");
    expect(
      within(rows[1]!).getByText("Waits on: Pick a router, A thread in another group"),
    ).toBeVisible();
    expect(within(rows[0]!).queryByText(/Waits on/)).toBeNull();
    expect(within(rows[1]!).queryByText("Summary")).toBeNull();
    expect(within(rows[2]!).queryByText("Summary")).toBeNull();

    const summary = within(rows[0]!).getByText("Summary");
    expect(summary.closest("details")).not.toHaveAttribute("open");
    await userEvent.click(summary);
    expect(summary.closest("details")).toHaveAttribute("open");
    expect(within(rows[0]!).getByText("Router chosen.")).toBeVisible();
  });

  it("renders a branch summary's markdown", async () => {
    const group = forkGroup({
      id: "gm",
      anchorKey: "a4",
      branches: [
        forkBranch("b1", {
          title: "Pick a router",
          status: { kind: "done" },
          summary: "Router chosen: `wouter`.",
        }),
      ],
    });
    await renderInRouter(card(group));
    await userEvent.click(screen.getByText("Summary"));
    expect(screen.getByText("wouter", { selector: "code, button" })).toBeVisible();
  });

  it("offers Reopen only on rows the server can reopen", async () => {
    const onReopen = vi.fn<(branch: ForkBranchView) => void>();
    const group = forkGroup({
      id: "gr",
      anchorKey: "a4",
      branches: [
        forkBranch("b1", { title: "Done one", status: { kind: "done" }, canReopen: true }),
        forkBranch("b2", { title: "Done two", status: { kind: "done" } }),
      ],
    });
    await renderInRouter(card(group, { ...actions(), onReopen }));
    expect(screen.queryByRole("button", { name: "Reopen Done two" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Reopen Done one" }));
    expect(onReopen).toHaveBeenCalledWith(group.branches[0]);
  });

  it("disables Reopen while its request is in flight", async () => {
    const group = forkGroup({
      id: "gr",
      anchorKey: "a4",
      branches: [
        forkBranch("b1", { title: "Done one", status: { kind: "done" }, canReopen: true }),
      ],
    });
    await renderInRouter(
      card(group, {
        ...actions(),
        onReopen: vi.fn<(branch: ForkBranchView) => void>(),
        reopening: new Set(["b1"]),
      }),
    );
    expect(screen.getByRole("button", { name: "Reopen Done one" })).toBeDisabled();
  });

  it("counts Done branches not yet pulled in Pull N completed now, and calls back with the group", async () => {
    const onPullCompleted = vi.fn<(group: ForkGroupView) => void>();
    const group = forkGroup({
      id: "gp",
      anchorKey: "a4",
      state: "settled",
      branches: [
        forkBranch("b1", { status: { kind: "done" } }),
        forkBranch("b2", { status: { kind: "done" }, pulled: true }),
        forkBranch("b3", { status: { kind: "done" } }),
        forkBranch("b4", { status: { kind: "dropped" } }),
      ],
    });
    await renderInRouter(card(group, { ...actions(), onPullCompleted }));
    await userEvent.click(screen.getByRole("button", { name: "Pull 2 completed now" }));
    expect(onPullCompleted).toHaveBeenCalledWith(group);
  });

  it("hides Pull when every Done branch was pulled", async () => {
    const pulled = forkGroup({
      id: "gp",
      anchorKey: "a4",
      branches: [forkBranch("b1", { status: { kind: "done" }, pulled: true }), forkBranch("b2")],
    });
    await renderInRouter(
      card(pulled, { ...actions(), onPullCompleted: vi.fn<(group: ForkGroupView) => void>() }),
    );
    expect(screen.queryByRole("button", { name: /^Pull/ })).toBeNull();
  });

  it("hides Pull without a handler", async () => {
    const group = forkGroup({
      id: "gp",
      anchorKey: "a4",
      branches: [forkBranch("b1", { status: { kind: "done" } })],
    });
    await renderInRouter(card(group));
    expect(screen.queryByRole("button", { name: /^Pull/ })).toBeNull();
  });

  it("disables Pull while its request is in flight", async () => {
    const group = forkGroup({
      id: "gp",
      anchorKey: "a4",
      branches: [forkBranch("b1", { status: { kind: "done" } })],
    });
    await renderInRouter(
      card(group, {
        ...actions(),
        onPullCompleted: vi.fn<(group: ForkGroupView) => void>(),
        pulling: true,
      }),
    );
    expect(screen.getByRole("button", { name: "Pull 1 completed now" })).toBeDisabled();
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
      anchorKey: "a4",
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
      card(forkGroup({ id: "gf", anchorKey: "a4", branches: [failedBranch] }), handlers),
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

  it("orders the footer Add branch, Pull, Cancel fork", async () => {
    const group = forkGroup({
      id: "gf",
      anchorKey: "a4",
      branches: [forkBranch("b1", { status: { kind: "done" } }), forkBranch("b2")],
    });
    await renderInRouter(
      card(group, { ...actions(), onPullCompleted: vi.fn<(group: ForkGroupView) => void>() }),
    );
    const footer = screen.getByRole("button", { name: "Cancel fork" }).closest("footer");
    const names = [...(footer?.querySelectorAll("button") ?? [])].map((b) => b.textContent?.trim());
    expect(names).toEqual(["Add branch", "Pull 1 completed now", "Cancel fork"]);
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
    await renderInRouter(card(forkGroup({ id: "g40", anchorKey: "a4", branches })));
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
    await renderInRouter(card(forkGroup({ id: "g8", anchorKey: "a4", branches })));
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
        anchorKey: "a4",
        state,
        branches: [forkBranch("b1", { status: { kind: "dropped" }, canComplete: false })],
      });
      await renderInRouter(card(group));
      expect(screen.getByRole("region", { name: "Fork · 1/1 settled" })).toBeVisible();
      expect(screen.getByText(state === "settled" ? "Settled" : "Cancelled")).toBeVisible();
      expect(screen.queryByRole("button", { name: "Add branch" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Cancel fork" })).toBeNull();
      expect(screen.getByRole("link", { name: "Canopy" })).toBeVisible();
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
