import { launchPlan, pendingPlan, planBranch } from "@/mocks/plans-mock";
import type { PlanView } from "@pi-canopy/shared/plans/plan-view";
import { renderInProject, testThreadHref } from "@/test/project-router";
import { withAttachedFiles } from "@pi-canopy/shared/plans/brief-attachments";
import { fireEvent, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import { branchCount, dependencyLabel, parentLabel, PlanCard } from "../plan-card";

/** The launched card links into the app, so it renders inside a router. */
async function renderInRouter(ui: ReactNode) {
  renderInProject(ui);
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
  it("names a plan branch by title and a thread by ID and title", () => {
    expect(dependencyLabel({ kind: "branch", key: "b1" }, branches)).toBe("Schema");
    const dep = {
      kind: "thread",
      threadId: "t",
      shortId: "a1b2",
      title: "Auth refactor",
    } as const;
    expect(dependencyLabel(dep, branches)).toBe("a1b2 Auth refactor");
    const live = [{ id: "t", title: "Auth refactor", nodeLabel: "3A.4A" }];
    expect(dependencyLabel(dep, branches, live)).toBe("3A.4A Auth refactor");
  });
  it("says a deleted thread is deleted", () => {
    expect(
      dependencyLabel({ kind: "thread", threadId: "t", shortId: null, title: null }, branches),
    ).toBe("deleted thread");
  });
});

describe("parentLabel", () => {
  const branches = [{ key: "b1", title: "Schema" }];
  const threads = [{ id: "t-auth", title: "Auth refactor" }];
  it("names HEAD, a thread by title, and an earlier node by title", () => {
    expect(parentLabel({ kind: "head" }, branches, threads)).toBe("HEAD");
    expect(parentLabel({ kind: "thread", threadId: "t-auth" }, branches, threads)).toBe(
      "Auth refactor",
    );
    expect(parentLabel({ kind: "branch", key: "b1" }, branches, threads)).toBe("Schema");
  });
  it("prefers the title stored in the plan (F48)", () => {
    expect(
      parentLabel({ kind: "thread", threadId: "t-auth", title: "Auth v1" }, branches, threads),
    ).toBe("Auth v1");
    expect(
      parentLabel({ kind: "thread", threadId: "t-gone", title: "Auth v1" }, branches, []),
    ).toBe("Auth v1");
  });
  it("falls back when the thread is not known", () => {
    expect(parentLabel({ kind: "thread", threadId: "t-gone" }, branches, threads)).toBe(
      "another thread",
    );
  });
});

/** A pending plan of `count` discuss branches. */
function planOf(count: number): PlanView {
  return pendingPlan({
    branches: Array.from({ length: count }, (_, i) =>
      planBranch({ key: `b${i}`, title: `Node ${i}`, mode: "discuss" }),
    ),
  });
}

describe("PlanCard", () => {
  it("notes a plan over the recommended 20 nodes and still offers Launch", async () => {
    const big = await renderInRouter(
      <PlanCard plan={planOf(24)} actions={<button>Launch</button>} />,
    );
    expect(within(big).getByRole("note")).toHaveTextContent(
      "24 nodes is more than the 20 we recommend for one plan. A big tree is harder to review and costs more, but you can still launch it.",
    );
    expect(within(big).getByRole("button", { name: "Launch" })).toBeEnabled();
  });

  it("adds no size note to a plan of 20 nodes", async () => {
    const fits = await renderInRouter(<PlanCard plan={planOf(20)} />);
    expect(within(fits).queryByRole("note")).toBeNull();
  });

  it("shows each node's parent, owned paths, skills with run-first marked, and extensions", async () => {
    const plan = pendingPlan({
      branches: [
        planBranch({
          key: "a",
          title: "Schema",
          mode: "discuss",
          skills: ["tdd", "design"],
          runFirst: ["tdd"],
          extensions: ["web-search"],
        }),
        planBranch({ key: "b", title: "API", parent: { kind: "branch", key: "a" } }),
        planBranch({ key: "c", title: "UI", parent: { kind: "thread", threadId: "t-auth" } }),
      ],
    });
    const card = await renderInRouter(
      <PlanCard plan={plan} threads={[{ id: "t-auth", title: "Auth refactor" }]} />,
    );
    const items = within(card).getAllByRole("listitem");
    const setup = (item: HTMLElement) =>
      within(item)
        .getAllByRole("term")
        .map((term) => `${term.textContent}: ${term.nextElementSibling?.textContent}`);
    expect(setup(items[0]!)).toEqual([
      "Parent: HEAD",
      "Skills: tdd· run firstdesign",
      "Extensions: web-search",
    ]);
    expect(setup(items[1]!)).toEqual(["Parent: Schema", "Owns: packages/b"]);
    expect(setup(items[2]!)).toEqual(["Parent: Auth refactor", "Owns: packages/c"]);
  });

  it("says which trees it starts after (multi-tree Grow FR-V4), and nothing when none", async () => {
    const after = [
      { planId: "plan-0", title: "Schema" },
      { planId: "plan-9", title: "API" },
    ];
    const card = await renderInRouter(<PlanCard plan={{ ...pendingPlan(), after }} />);
    const list = within(card).getByRole("list", { name: "Starts after" });
    expect(
      within(list)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Starts after Schema", "Starts after API"]);
  });

  it("shows no Starts after line on a plan that starts at launch", async () => {
    const card = await renderInRouter(<PlanCard plan={pendingPlan()} />);
    expect(within(card).queryByRole("list", { name: "Starts after" })).toBeNull();
  });

  it("shows each pending branch with its brief, mode, dependencies and tags", async () => {
    const card = await renderInRouter(<PlanCard plan={pendingPlan()} />);
    expect(card.id).toBe("plan-plan-1");
    expect(within(card).getByText("Plan · 3 branches")).toBeTruthy();
    // The card is an h2 under the thread's h1, so its branches are h3 (axe heading-order).
    expect(within(card).getByRole("heading", { level: 2 })).toHaveTextContent("Plan · 3 branches");
    const headings = within(card).getAllByRole("heading", { level: 3 });
    expect(headings.map((h) => h.textContent)).toEqual([
      "Schema and migration",
      "Plan card UI",
      "Wire Launch to the server",
    ]);
    expect(within(card).getByText("After Schema and migration")).toBeTruthy();
    expect(within(card).getByText("After a1b2 Auth refactor")).toBeTruthy();
    expect(within(card).getByText("#web")).toBeTruthy();
    expect(within(card).getAllByText("build")).toHaveLength(2);
  });

  it("keeps a brief's attached files behind a toggle that opens and closes", async () => {
    const brief = withAttachedFiles("Port the board.", [
      {
        path: ".pi/v6.js",
        from: 1,
        to: 1,
        lines: 9,
        sha: "b".repeat(64),
        purpose: "const board = 1;",
      },
    ]);
    const plan = pendingPlan({ branches: [planBranch({ key: "a", title: "Port", brief })] });
    const card = await renderInRouter(<PlanCard plan={plan} />);
    expect(within(card).getByText("Port the board.")).toBeTruthy();
    expect(within(card).queryByText(".pi/v6.js")).toBeNull();
    const toggle = within(card).getByRole("button", { name: "1 attached file" });
    fireEvent.click(toggle);
    expect(within(card).getByText(".pi/v6.js")).toBeTruthy();
    fireEvent.click(toggle);
    expect(within(card).queryByText(".pi/v6.js")).toBeNull();
  });

  it("collapses a discarded plan to one line", async () => {
    const plan: PlanView = { ...pendingPlan(), state: "discarded" };
    const card = await renderInRouter(<PlanCard plan={plan} />);
    expect(within(card).getByText("Plan discarded (3 branches)")).toBeTruthy();
    expect(within(card).queryByRole("heading", { level: 3 })).toBeNull();
  });

  it("lists a launched plan's branches as links to their chats with a status chip", async () => {
    const card = await renderInRouter(<PlanCard plan={launchPlan(pendingPlan())} />);
    expect(within(card).getByText("Launched 3 branches")).toBeTruthy();
    const links = within(card).getAllByRole("link");
    expect(links).toHaveLength(3);
    expect(links[0]?.getAttribute("href")).toBe(testThreadHref("thread-1", "plan-1-b1"));
  });

  it("links a plan branch through the root its thread is in", async () => {
    const launched = launchPlan(pendingPlan());
    if (launched.state !== "launched") throw new Error("plan did not launch");
    const first = launched.branches[0];
    if (first?.thread === null || first === undefined) throw new Error("branch thread missing");
    first.thread.rootId = "feature-root";

    const card = await renderInRouter(<PlanCard plan={launched} />);

    expect(within(card).getAllByRole("link")[0]?.getAttribute("href")).toBe(
      testThreadHref("feature-root", "plan-1-b1"),
    );
  });
});
