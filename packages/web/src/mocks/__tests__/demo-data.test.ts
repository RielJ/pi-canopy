import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEMO_DRIVER_ID,
  DEMO_PLAN_ID,
  DEMO_PROGRESS_MS,
  DEMO_PROJECT_ID,
  DEMO_ROOT_ID,
  DEMO_THREAD_IDS,
  kakemonoDemo,
} from "../demo-data";
import { createMockApi } from "../handlers";
import { mockGraphPatch } from "../graph-mock";
import { launchPlan } from "../plans-mock";

const NOW = 1_800_000_000_000;

afterEach(() => {
  vi.useRealTimers();
});

/** Launch the demo plan. `settle` runs every timed step, leaving the tree mid-run. */
function launchedDemo({ settle = true }: { settle?: boolean } = {}) {
  vi.useFakeTimers();
  const options = kakemonoDemo(NOW);
  const mock = createMockApi({ signedIn: true, ...options });
  const plan = mock.state.threadPlans[DEMO_DRIVER_ID]?.find(
    (candidate) => candidate.id === DEMO_PLAN_ID,
  );
  if (plan === undefined) throw new Error("demo plan missing");
  const launched = launchPlan(plan);
  if (launched.state !== "launched") throw new Error("demo plan did not launch");
  // The launch route stores the launched plan before later steps update its card.
  mock.state.threadPlans[DEMO_DRIVER_ID] = [launched];
  const push = {
    rootGraph: vi.fn<(rootId: string) => void>(),
    plans: vi.fn<(threadId: string) => void>(),
  };
  options.scenario?.afterPlanLaunch?.(launched, mock.state, push);
  if (settle) vi.runAllTimers();
  return { launched, options, mock, push };
}

function depth(threads: readonly ChatListItem[], id: string): number {
  const parent = threads.find((thread) => thread.id === id)?.parentId ?? null;
  return parent === null ? 0 : 1 + depth(threads, parent);
}

function isAncestor(threads: readonly ChatListItem[], ancestor: string, id: string): boolean {
  const parent = threads.find((thread) => thread.id === id)?.parentId ?? null;
  return parent !== null && (parent === ancestor || isAncestor(threads, ancestor, parent));
}

describe("kakemonoDemo", () => {
  it("opens on one Kakemono Grow plan with existing history and Seeds", () => {
    const demo = kakemonoDemo(NOW);
    expect(demo.projects).toEqual([
      expect.objectContaining({ id: DEMO_PROJECT_ID, name: "Kakemono", baseBranch: "main" }),
    ]);
    expect(demo.threadPlans?.[DEMO_DRIVER_ID]).toEqual([
      expect.objectContaining({ id: DEMO_PLAN_ID, state: "pending" }),
    ]);
    expect(demo.roots?.filter((root) => root.system === undefined)).toHaveLength(2);
    expect(demo.roots?.some((root) => root.id === DEMO_ROOT_ID)).toBe(false);
    expect(demo.tasks?.map((task) => task.title)).toEqual(
      expect.arrayContaining([
        "Add structured logging for source health changes",
        "Pause wallpaper rotation on one display",
      ]),
    );
  });

  it("launches every branch in its starting state, then advances on a timer", () => {
    const { launched, mock, push } = launchedDemo({ settle: false });
    const statuses = () =>
      Object.values(DEMO_THREAD_IDS).map(
        (id) => mock.state.threads.find((thread) => thread.id === id)?.status.kind,
      );
    expect(launched.branches.map((branch) => branch.thread?.status.kind)).toEqual([
      "building",
      ...Array.from({ length: 5 }, () => "waiting_on_sibling"),
    ]);
    expect(statuses()).not.toContain("done");
    expect(mock.state.roots.find((root) => root.id === DEMO_ROOT_ID)?.statusCounts).toEqual({
      waiting: 1,
      building: 1,
      waiting_on_sibling: 5,
    });

    vi.advanceTimersByTime(DEMO_PROGRESS_MS[0]);
    expect(statuses()).toEqual([
      "done",
      "building",
      "waiting_on_sibling",
      "waiting_on_sibling",
      "waiting_on_sibling",
      "waiting_on_sibling",
    ]);
    expect(push.rootGraph).toHaveBeenCalledWith(DEMO_ROOT_ID);
    expect(push.plans).toHaveBeenCalledWith(DEMO_DRIVER_ID);
  });

  it("presents one active feature tree that is deeper than it is wide", () => {
    const { launched, mock } = launchedDemo();
    expect(launched.branches.map((branch) => branch.thread?.rootId)).toEqual(
      Array.from({ length: 6 }, () => DEMO_ROOT_ID),
    );
    expect(launched.branches.map((branch) => branch.thread?.status.kind)).toEqual([
      "done",
      "done",
      "needs_you",
      "waiting_on_sibling",
      "waiting_on_sibling",
      "checking",
    ]);
    const featureRoots = mock.state.roots.filter((root) => root.system === undefined);
    const active = featureRoots.filter((root) => root.id === DEMO_ROOT_ID);
    expect(active).toHaveLength(1);
    expect(featureRoots.filter((root) => root.id !== DEMO_ROOT_ID)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ statusCounts: { merged: 1 } }),
        expect.objectContaining({ statusCounts: { merged: 1 } }),
      ]),
    );

    const tree = mock.state.threads.filter((thread) => thread.rootId === DEMO_ROOT_ID);
    expect(mockGraphPatch(DEMO_ROOT_ID, NOW, mock.state.threads).upsertNodes).toHaveLength(7);
    const maxDepth = Math.max(...tree.map((thread) => depth(tree, thread.id)));
    const maxChildren = Math.max(
      ...tree.map((node) => tree.filter((thread) => thread.parentId === node.id).length),
    );
    expect(maxDepth).toBe(5);
    expect(maxChildren).toBe(2);
    expect(tree.every((thread) => thread.mode === "build")).toBe(true);
  });

  it("puts every open dependency beneath the node it waits on", () => {
    const { mock } = launchedDemo();
    const tree = mock.state.threads.filter((thread) => thread.rootId === DEMO_ROOT_ID);
    const openDependencies = tree.flatMap((thread) =>
      thread.dependsOn
        .filter((dependency) =>
          tree.some((candidate) => candidate.id === dependency && candidate.status.kind !== "done"),
        )
        .map((dependency) => [dependency, thread.id] as const),
    );
    expect(
      openDependencies.filter(([dependency, threadId]) =>
        isAncestor(tree, dependency, threadId) ? false : true,
      ),
    ).toEqual([]);
  });

  it("shows an option-based mock question and node-to-node messages", () => {
    const { mock } = launchedDemo();
    const display = JSON.stringify(mock.state.threadViews[DEMO_THREAD_IDS.display]);
    const adapters = JSON.stringify(mock.state.threadViews[DEMO_THREAD_IDS.adapters]);
    expect(display).toContain("ask_user_question");
    expect(display).toContain("Independent per display");
    expect(display).not.toContain("Source health layer");
    expect(adapters).toContain("canopy.node_message");
    expect(adapters).toContain("Lock the source contract");
  });

  it("records the mock answer, advances the waiter, and sends its contract to that node", () => {
    const { options, mock } = launchedDemo();
    expect(options.scenario?.replyText?.(DEMO_THREAD_IDS.display)).toContain(
      "sent that contract to the scheduler node",
    );

    options.scenario?.afterReply?.(DEMO_THREAD_IDS.display, mock.state);

    expect(
      mock.state.threads.find((thread) => thread.id === DEMO_THREAD_IDS.display)?.status,
    ).toEqual({ kind: "done" });
    expect(
      mock.state.threads.find((thread) => thread.id === DEMO_THREAD_IDS.scheduler)?.status,
    ).toEqual({ kind: "building" });
    expect(mock.state.threads.find((thread) => thread.id === DEMO_ROOT_ID)?.status).toEqual({
      kind: "waiting",
      settled: 3,
      total: 6,
    });
    const scheduler = JSON.stringify(mock.state.threadViews[DEMO_THREAD_IDS.scheduler]);
    expect(scheduler).toContain("canopy.node_message");
    expect(scheduler).toContain("Route wallpapers per display");
    expect(scheduler).toContain("independent per-display queues");
  });
});
