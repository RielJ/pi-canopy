import {
  AgentResolveIntegrationRequestSchema,
  AgentResolveIntegrationResponseSchema,
  CleanupFeatureRequestSchema,
  MergeFeatureRequestSchema,
  ResolveIntegrationRequestSchema,
  ResolveIntegrationResponseSchema,
  type ApiError,
} from "@pi-canopy/shared/api/endpoints";
import type { ChatListItem, FeatureRootView, RootSummary } from "@pi-canopy/shared/api/views";
import {
  CleanupFeatureResultSchema,
  MergeFeatureResultSchema,
} from "@pi-canopy/shared/feature-roots/feature-root";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import { http, HttpResponse, type AnyHandler } from "msw";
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

function apiError(
  status: number,
  code: ApiError["error"]["code"],
  message: string,
  files?: readonly string[],
) {
  return HttpResponse.json(
    {
      error: { code, message, ...(files === undefined ? {} : { details: { files: [...files] } }) },
    } satisfies ApiError,
    { status },
  );
}

/** The files the mocked 409s name, in the message and in `details.files`, like the server. */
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

/** Adds the three feature roots, their HEADs and the conflicted node to `state`. */
export function seedFeatureRoots(state: MockData, now: number): void {
  const roots: [string, string, FeatureRootView][] = [
    [
      MOCK_FEATURE_ROOT_IDS.ready,
      "Token counts in the graph tooltip",
      { of: DRIVER_ID, branch: "canopy/feat-tooltips", mergeState: "none" },
    ],
    [
      MOCK_FEATURE_ROOT_IDS.merged,
      "Dark mode for the file viewer",
      { of: DRIVER_ID, branch: "canopy/feat-dark-mode", mergeState: "merged", cleanup: "offered" },
    ],
    [
      MOCK_FEATURE_ROOT_IDS.conflict,
      "Search across every root",
      {
        of: DRIVER_ID,
        branch: "canopy/feat-search",
        mergeState: "conflict",
        conflictFiles: ["packages/web/src/features/graph/search.ts", "packages/server/src/app.ts"],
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
        { id, rootId: id, kind: "head", title, status: { kind: "idle" }, parentId: null },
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
  if (new URLSearchParams(window.location.search).get("feature") === "sample") {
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
    http.post("/api/roots/:id/merge-feature", async ({ request, params }) => {
      await wait();
      const body = MergeFeatureRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      const found = featureRoot(String(params.id));
      if (found === undefined) return apiError(404, "not_found", "Not a feature root.");
      const { root, feature } = found;
      if (feature.mergeState === "merged") {
        return HttpResponse.json(MergeFeatureResultSchema.parse({ result: "already_merged" }));
      }
      if (root.id === MOCK_FEATURE_ROOT_IDS.ready && !refused.has(root.id)) {
        refused.add(root.id);
        return apiError(
          409,
          "conflict",
          `Main checkout has uncommitted changes: ${DIRTY_FILES.join(", ")}`,
          DIRTY_FILES,
        );
      }
      setFeature(root, {
        of: feature.of,
        branch: feature.branch,
        mergeState: "merged",
        cleanup: "offered",
      });
      return HttpResponse.json(
        MergeFeatureResultSchema.parse({ result: "merged", sha: "9c0ffee" }),
      );
    }),

    http.post("/api/roots/:id/cleanup", async ({ request, params }) => {
      await wait();
      const body = CleanupFeatureRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      const found = featureRoot(String(params.id));
      if (found === undefined) return apiError(404, "not_found", "Not a feature root.");
      const { root, feature } = found;
      if (feature.mergeState !== "merged") {
        return apiError(409, "conflict", "Merge the feature into base first.");
      }
      const keep = body.data.keep ?? false;
      setFeature(root, { ...feature, cleanup: keep ? "kept" : "done" });
      return HttpResponse.json(
        CleanupFeatureResultSchema.parse({
          cleanup: keep ? "kept" : "done",
          removedWorktrees: keep ? [] : [`/Users/dev/code/.canopy/${root.id}-integration`],
          deletedBranches: keep ? [] : [feature.branch],
          unmergedBranches: keep ? [] : (UNMERGED[root.id] ?? []),
        }),
      );
    }),

    http.post("/api/threads/:id/resolve-integration", async ({ request, params }) => {
      await wait();
      const body = ResolveIntegrationRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      const thread = state.threads.find((t) => t.id === String(params.id));
      if (
        thread === undefined ||
        thread.status.kind !== "needs_you" ||
        thread.status.cause !== "merge_conflict"
      ) {
        return apiError(404, "not_found", "No open integration conflict.");
      }
      if (!refused.has(thread.id)) {
        refused.add(thread.id);
        return apiError(
          409,
          "conflict",
          `Still unmerged in /Users/dev/code/.canopy/${thread.rootId}-integration: ${UNMERGED_FILES.join(", ")}`,
          UNMERGED_FILES,
        );
      }
      state.threads = state.threads.map((t) =>
        t.id === thread.id ? { ...t, status: { kind: "done" } } : t,
      );
      onChanged(thread.rootId);
      return HttpResponse.json(ResolveIntegrationResponseSchema.parse({ sha: "5eed1e5" }));
    }),

    // FR-M2 "Let agent resolve": the node's own agent takes the conflict; the mock only answers.
    http.post("/api/threads/:id/agent-resolve-integration", async ({ request, params }) => {
      await wait();
      const body = AgentResolveIntegrationRequestSchema.safeParse(await request.json());
      if (!body.success) return apiError(400, "bad_request", body.error.message);
      const thread = state.threads.find((t) => t.id === String(params.id));
      if (
        thread === undefined ||
        thread.status.kind !== "needs_you" ||
        thread.status.cause !== "merge_conflict"
      ) {
        return apiError(404, "not_found", "No open integration conflict.");
      }
      return HttpResponse.json(
        AgentResolveIntegrationResponseSchema.parse({ threadId: thread.id }),
      );
    }),
  ];
}
