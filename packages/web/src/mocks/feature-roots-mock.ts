import type { ChatListItem, FeatureRootView, RootSummary } from "@pi-canopy/shared/api/views";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import { type AnyHandler } from "msw";
import { mockError, mockRoute } from "./mock-route";
import { threadView, userEntry } from "./thread-fixtures";

/** The dev mock's feature roots (`?feature=sample`), all in `p-canopy`. */
export const MOCK_FEATURE_ROOT_IDS = {
  /** Not merged; the first Merge into base is refused for a dirty checkout. */
  ready: "feat-tooltips",
  /** Merged, Clean up and Keep offered; Clean up keeps one unmerged branch. */
  merged: "feat-dark-mode",
  /** Merge into base stopped on a conflict. */
  conflict: "feat-search",
} as const;

/** The node in {@link MOCK_FEATURE_ROOT_IDS.ready} that conflicted with the feature branch. */
export const MOCK_CONFLICT_NODE_ID = "feat-tooltips-node";

const DRIVER_ID = "root-canopy";
const UNMERGED: Record<string, string[]> = {
  [MOCK_FEATURE_ROOT_IDS.merged]: ["canopy/feat-dark-mode-spike"],
};

type MockData = {
  roots: RootSummary[];
  threads: ChatListItem[];
  threadViews: Record<string, unknown>;
};

const notFeatureRoot = () =>
  mockError({ status: 404, code: "not_found", message: "Not a feature root." });
const noConflict = () =>
  mockError({ status: 404, code: "not_found", message: "No open integration conflict." });

/** The files the mocked 409s name in `details.files`, like the server (F55). */
const DIRTY_FILES = ["README.md", ".env"] as const;
const UNMERGED_FILES = [
  "packages/web/src/features/graph/tooltip.tsx",
  "packages/web/src/features/graph/graph-canvas.tsx",
] as const;

function featureThread(
  fields: Pick<ChatListItem, "id" | "rootId" | "kind" | "title" | "status" | "parentId">,
  now: number,
): ChatListItem {
  return {
    ...fields,
    mode: fields.kind === "head" ? "discuss" : "build",
    lifecycle: "active",
    archived: false,
    messageCount: 1,
    dependsOn: [],
    pulledFrom: [],
    settings: defaultRunSettingsView(),
    projectId: "p-canopy",
    lastActivityAt: now,
  };
}

/** Every mock feature's nodes are completed, so Merge into base shows. */
const ALL_DONE = { done: 2, total: 2, needsYou: 0 } as const satisfies FeatureRootView["progress"];

/** Adds the three feature roots, their HEADs and the conflicted node to `state`. */
export function seedFeatureRoots(state: MockData, now: number): void {
  const roots: [string, string, FeatureRootView][] = [
    [
      MOCK_FEATURE_ROOT_IDS.ready,
      "Token counts in the graph tooltip",
      {
        of: DRIVER_ID,
        branch: "canopy/feat-tooltips",
        base: "main",
        mergeState: "none",
        progress: ALL_DONE,
        // Tree workflow U4b: main moved under it, and the search tree edits the same file.
        health: {
          baseConflict: { base: "main", files: ["packages/web/src/app/app.tsx"], at: 0 },
          crossTree: [
            {
              otherRootId: "feat-search",
              files: ["packages/web/src/features/graph/search.ts"],
              at: 0,
            },
          ],
        },
      },
    ],
    [
      MOCK_FEATURE_ROOT_IDS.merged,
      "Dark mode for the file viewer",
      {
        of: DRIVER_ID,
        branch: "canopy/feat-dark-mode",
        base: "main",
        mergeState: "merged",
        cleanup: "offered",
        progress: ALL_DONE,
        budget: { usd: 24, estimateUsd: 11.8, spentUsd: 9.4 },
      },
    ],
    [
      MOCK_FEATURE_ROOT_IDS.conflict,
      "Search across every root",
      {
        of: DRIVER_ID,
        branch: "canopy/feat-search",
        // No `base`: its strip says "base".
        mergeState: "conflict",
        conflictFiles: ["packages/web/src/features/graph/search.ts", "packages/server/src/app.ts"],
        progress: ALL_DONE,
        // Tree workflow K10: spend passed the budget, so automatic turns are paused.
        budget: { usd: 10, estimateUsd: 5.9, spentUsd: 12.5, overAt: 0 },
      },
    ],
  ];
  roots.forEach(([id, title, feature], index) => {
    const at = now - (index + 1) * 60_000;
    state.roots.push({
      id,
      title,
      projectId: "p-canopy",
      feature,
      repo: { path: "/Users/dev/code/pi-canopy", baseBranch: "main", baseSha: "4f2a9c1" },
      baseShortSha: "4f2a9c1",
      createdAt: at,
      lastActivityAt: at,
      threadCount: id === MOCK_FEATURE_ROOT_IDS.ready ? 2 : 1,
      statusCounts: id === MOCK_FEATURE_ROOT_IDS.ready ? { idle: 1, needs_you: 1 } : { idle: 1 },
    });
    state.threads.push(
      featureThread(
        {
          id,
          rootId: id,
          kind: "head",
          title,
          status: { kind: feature.mergeState === "merged" ? "merged" : "idle" },
          parentId: null,
        },
        at,
      ),
    );
    state.threadViews[id] = threadView({ entries: [userEntry(1, title)] });
  });
  const nodeTitle = "Show input and output tokens per node";
  state.threads.push(
    featureThread(
      {
        id: MOCK_CONFLICT_NODE_ID,
        rootId: MOCK_FEATURE_ROOT_IDS.ready,
        kind: "fork",
        title: nodeTitle,
        status: { kind: "needs_you", cause: "merge_conflict" },
        parentId: MOCK_FEATURE_ROOT_IDS.ready,
      },
      now - 60_000,
    ),
  );
  state.threadViews[MOCK_CONFLICT_NODE_ID] = threadView({ entries: [userEntry(1, nodeTitle)] });
}

/**
 * Merge into base, Clean up and I resolved it (FR-M2 to FR-M4). With `?feature=sample` in the
 * page URL the dev mock seeds {@link seedFeatureRoots}. The ready root's first merge is refused
 * for a dirty checkout and the conflicted node's first resolve gets a 409, so both paths show.
 */
export function featureRootsHandlers({
  state,
  wait,
  onChanged,
}: {
  state: MockData;
  wait: () => Promise<unknown>;
  onChanged: (rootId: string) => void;
}): AnyHandler[] {
  const search = globalThis.location?.search ?? "";
  if (new URLSearchParams(search).get("feature") === "sample") {
    seedFeatureRoots(state, Date.now());
  }
  const refused = new Set<string>();
  const setFeature = (root: RootSummary, feature: FeatureRootView) => {
    state.roots = state.roots.map((r) => (r.id === root.id ? { ...r, feature } : r));
    onChanged(root.id);
  };
  const featureRoot = (id: string) => {
    const root = state.roots.find((r) => r.id === id);
    return root?.feature === undefined ? undefined : { root, feature: root.feature };
  };

  return [
    mockRoute("mergeFeature", async ({ params }) => {
      await wait();
      const found = featureRoot(params.id);
      if (found === undefined) return notFeatureRoot();
      const { root, feature } = found;
      if (feature.mergeState === "merged") return { result: "already_merged" };
      if (root.id === MOCK_FEATURE_ROOT_IDS.ready && !refused.has(root.id)) {
        refused.add(root.id);
        return mockError({
          status: 409,
          code: "conflict",
          message: "Main checkout has uncommitted changes.",
          details: { files: [...DIRTY_FILES] },
        });
      }
      setFeature(root, {
        of: feature.of,
        branch: feature.branch,
        mergeState: "merged",
        cleanup: "offered",
        progress: feature.progress,
      });
      return { result: "merged", sha: "9c0ffee" };
    }),

    mockRoute("cleanupFeature", async ({ body, params }) => {
      await wait();
      const found = featureRoot(params.id);
      if (found === undefined) return notFeatureRoot();
      const { root, feature } = found;
      if (feature.mergeState !== "merged") {
        return mockError({
          status: 409,
          code: "conflict",
          message: "Merge the feature into base first.",
        });
      }
      const keep = body.keep ?? false;
      setFeature(root, { ...feature, cleanup: keep ? "kept" : "done" });
      return {
        cleanup: keep ? "kept" : "done",
        removedWorktrees: keep ? [] : [`/Users/dev/code/.canopy/${root.id}-integration`],
        deletedBranches: keep ? [] : [feature.branch],
        unmergedBranches: keep ? [] : (UNMERGED[root.id] ?? []),
      };
    }),

    mockRoute("setTreeBudget", async ({ body, params }) => {
      await wait();
      const found = featureRoot(params.id);
      if (found === undefined) return notFeatureRoot();
      const { root, feature } = found;
      const spentUsd = feature.budget?.spentUsd ?? 0;
      const budget = {
        usd: body.usd,
        spentUsd,
        ...(spentUsd < body.usd ? {} : { overAt: Date.now() }),
      };
      setFeature(root, { ...feature, budget });
      return { budget };
    }),

    mockRoute("resolveIntegration", async ({ params }) => {
      await wait();
      const thread = state.threads.find((t) => t.id === params.id);
      if (
        thread === undefined ||
        thread.status.kind !== "needs_you" ||
        thread.status.cause !== "merge_conflict"
      ) {
        return noConflict();
      }
      if (!refused.has(thread.id)) {
        refused.add(thread.id);
        return mockError({
          status: 409,
          code: "conflict",
          message: `Still unmerged in /Users/dev/code/.canopy/${thread.rootId}-integration.`,
          details: { files: [...UNMERGED_FILES] },
        });
      }
      state.threads = state.threads.map((t) =>
        t.id === thread.id ? { ...t, status: { kind: "done" } } : t,
      );
      onChanged(thread.rootId);
      return { sha: "5eed1e5" };
    }),

    // FR-M2 "Let agent resolve": the node's own agent takes the conflict; the mock only answers.
    mockRoute("agentResolveIntegration", async ({ params }) => {
      await wait();
      const thread = state.threads.find((t) => t.id === params.id);
      if (
        thread === undefined ||
        thread.status.kind !== "needs_you" ||
        thread.status.cause !== "merge_conflict"
      ) {
        return noConflict();
      }
      return { threadId: thread.id };
    }),
  ];
}
