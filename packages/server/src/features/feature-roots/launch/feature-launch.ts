/**
 * Feature roots from a driver's Launch (loop factory FR-I6, FR-I7, FR-E8).
 *
 * The first Launch of each driver plan (multi-tree Grow FR-T1) creates a feature root: branch
 * `canopy/feat-<slug>` from the project's base branch, then one commit that writes the HEAD row
 * (`featureOf`, `featureBranch`, base = the feature branch), the brief as the HEAD's first entry,
 * the `RootRequests` record `feature-root:<planId>`, and `featureRootId` on the driver when it is
 * the driver's first tree. A retry finds the record and creates nothing.
 *
 * The brief: `launch` takes it from its caller when given, else from `FeatureBriefWriter`. The
 * default writer builds it from the driver's title, its summary when it has one, and the plan. A
 * `write_summary` turn on the driver cannot be awaited here: the Launch often runs inside the
 * driver's own `launch_plan` tool call, and `write_summary` on a driver completes it (W6). A
 * model-written brief therefore has to come in as a `launch_plan` argument (F3).
 */
import { agentRole } from "@pi-canopy/shared/threads/thread-role";
import { applyAgentFor } from "@/features/runs/agent-for";
import type { Context } from "@earendil-works/chord/context";
import type { Harness, Tx } from "@earendil-works/pi-durable";
import type { Plan, PlanBranch } from "@pi-canopy/shared/threads/plan";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { launchBudget } from "@pi-canopy/shared/tree-metrics/tree-budget";
import { isFeatureRoot, isTreeNode } from "@/features/feature-roots/is-feature-root";
import { ensureGitBranch, freeBranchName } from "../feature-branch";
import type { ProjectService } from "@/features/projects/project-service";
import { resolveRepo } from "@/features/threads/repo";
import type { HandoffBar } from "@pi-canopy/shared/threads/handoff";
import { RootRequests, ThreadDocs } from "@/features/threads/thread-docs";
import type { ProjectedThread, ThreadProjection } from "@/features/threads/views/projection";

/** The entry kind of the brief at the start of a feature root's HEAD (FR-I6 step 2). */
export const FEATURE_BRIEF_ENTRY = "canopy.feature_brief";

/**
 * A bookkeeping entry (no `model`, so the model never sees it) on a node that gets a child before
 * it has run: a branch needs an entry in its parent to anchor its fork group.
 *
 * Kept on purpose (F14): `ForkGroup.anchorEntryId` must name a real entry. The card's Retry Split
 * sends it back, and Split reads it through `parseEntryId` (`threads/forks/split.ts`), which
 * refuses anything but a positive entry id. A group on an empty parent would need a nullable
 * anchor in the shared `ForkGroup` schema, the web placement and Split.
 */
export const FEATURE_NODE_ANCHOR_ENTRY = "canopy.feature_node_anchor";

/**
 * The feature root's title and the text of its HEAD's first entry. `handoff` is set when the text
 * is a rendered handoff doc (thread-structure FR-H1); the root keeps it for FR-H3.
 */
export type FeatureBrief = {
  readonly title: string;
  readonly text: string;
  readonly handoff?: HandoffBar;
};

/** Writes the feature brief of a driver's first Launch. */
export type FeatureBriefWriter = (input: {
  readonly driver: ProjectedThread;
  readonly plan: Plan;
}) => Promise<FeatureBrief>;

/** The `RootRequests` key of the feature root a plan's Launch creates. */
export function featureRootRequestId(planId: string): string {
  return `feature-root:${planId}`;
}

/** The default brief: the driver's title, its summary when it has one, and the plan's nodes. */
export function planBrief({ driver, plan }: { driver: ProjectedThread; plan: Plan }): FeatureBrief {
  const nodes = plan.branches.map((branch) => {
    const firstLine = branch.brief.split("\n", 1)[0] ?? "";
    return `- **${branch.title}** (${branch.mode}): ${firstLine}`;
  });
  const summary = driver.doc.summary === null ? [] : ["## Summary", "", driver.doc.summary, ""];
  const text = [`# ${driver.doc.title}`, "", ...summary, "## Plan", "", ...nodes].join("\n");
  return { title: driver.doc.title, text };
}

/**
 * Launches feature roots on the pi engine when the project's setting says so (option1-rewrite.md
 * R4). The HEAD gets the brief, plan included, and proposes the plan's nodes itself.
 */
export type PiRootLauncher = {
  runsOnPi(projectId: string): boolean;
  /** Whether `rootId` is a pi tree. */
  isPiRoot(rootId: string): boolean;
  /** Writes the tree and queues the brief; returns the HEAD's node id, which is the root id. */
  launch(input: {
    readonly projectId: string;
    readonly title: string;
    readonly brief: string;
    readonly cwd: string;
    /**
     * The project's checkout, the feature branch the HEAD's build nodes start from, and the base
     * branch Merge into base targets.
     */
    readonly git: {
      readonly repoPath: string;
      readonly branch: string;
      readonly mergeInto: string;
      readonly baseSha?: string;
    };
    /** The driver whose chat gets the tree's milestones. */
    readonly featureOf: string;
  }): string;
};

export type EnsureRootResult =
  | {
      readonly kind: "ok";
      readonly rootId: string;
      /** The root is a pi tree: its HEAD spawns the plan's nodes, not the plan service. */
      readonly pi?: true;
    }
  | { readonly kind: "conflict"; readonly message: string };

export type FeatureLauncher = {
  /** The Improve root of `threadId` when the thread is a live driver in it, else undefined. */
  improveRootOf(threadId: string): ProjectedThread | undefined;
  /**
   * Tree workflow U7: the feature tree `threadId` is the HEAD of or a live node below, else
   * undefined. A plan it proposes spawns nodes into that tree (the HEAD's: leftover work).
   */
  treeOf(
    threadId: string,
  ): { readonly rootId: string; readonly projectId: string | undefined } | undefined;
  /** The plan's feature root, created on the first call for that plan (FR-I6 steps 1–3, 5). */
  ensureRoot(input: {
    driverId: string;
    plan: Plan;
    brief?: FeatureBrief | undefined;
    /** Multi-tree Grow FR-W3: the roots this tree waits for. Empty or absent: none. */
    waitsOn?: readonly string[] | undefined;
  }): Promise<EnsureRootResult>;
  /**
   * Stamp skills and extensions on a node created with `autoStart: false`, and set `autoStart`,
   * in one commit. A node that already has `skills` was stamped by an earlier try: left alone.
   */
  stampNode(input: {
    nodeId: string;
    projectId: string | undefined;
    branch: PlanBranch;
    /** Tree workflow U6: the node's place in its chain. Absent: not in a chain. */
    chain?: ThreadDoc["chain"];
  }): Promise<void>;
  /**
   * Give `parentId` an entry to branch from when it has none yet (a node that has not run), so a
   * node can sit under it (FR-I6 step 4). Writes nothing when the thread has an entry.
   */
  anchorParent(parentId: string): Promise<void>;
  /** In the commit that marks the plan launched: the driver's `waves` + 1 (FR-I7). */
  countWave(tx: Tx, driverId: string): Promise<void>;
};

/** The project's enabled extension ids (FR-E8). */
export type EnabledExtensions = (projectId: string) => Promise<readonly string[]>;

export function createFeatureLauncher({
  harness,
  projection,
  projects,
  enabledExtensions = async () => [],
  writeBrief = async (input) => planBrief(input),
  piRoots,
  context,
  now = Date.now,
}: {
  harness: Harness;
  projection: Pick<ThreadProjection, "thread" | "threads" | "track">;
  projects?: Pick<ProjectService, "get"> | undefined;
  enabledExtensions?: EnabledExtensions | undefined;
  writeBrief?: FeatureBriefWriter | undefined;
  /** Read per launch: the pi-trees feature starts after this one. Absent: Durable only. */
  piRoots?: (() => PiRootLauncher) | undefined;
  context: Context;
  now?: () => number;
}): FeatureLauncher {
  function improveRootOf(threadId: string): ProjectedThread | undefined {
    const thread = projection.thread(threadId);
    if (thread === undefined || thread.doc.kind === "head" || thread.doc.deletedAt !== undefined) {
      return undefined;
    }
    const root = projection.thread(thread.doc.rootId);
    return root?.doc.system === "improve" ? root : undefined;
  }

  async function createRoot(input: {
    driver: ProjectedThread;
    improve: ProjectedThread;
    plan: Plan;
    brief: FeatureBrief | undefined;
    waitsOn: readonly string[];
  }): Promise<EnsureRootResult> {
    const { driver, improve, plan, waitsOn } = input;
    const repo = improve.doc.repo;
    if (repo === undefined) return { kind: "conflict", message: "The Improve root has no repo" };
    const projectId = improve.doc.projectId;
    const project = projectId === undefined ? undefined : projects?.get(projectId);
    const baseBranch = project?.baseBranch ?? repo.baseBranch;

    const brief = input.brief ?? (await writeBrief({ driver, plan }));
    const featureBranch = freeBranchName({
      threads: projection.threads(),
      repoPath: repo.path,
      title: brief.title,
    });
    const gitProblem = await ensureGitBranch({
      cwd: repo.path,
      branch: featureBranch,
      base: baseBranch,
      context,
    });
    if (gitProblem !== null) return { kind: "conflict", message: gitProblem };
    const check = await resolveRepo({ repoPath: repo.path, baseBranch: featureBranch });
    if (check.kind === "invalid") return { kind: "conflict", message: check.message };

    const pi = piRoots?.();
    if (pi !== undefined && projectId !== undefined && pi.runsOnPi(projectId)) {
      const rootId = pi.launch({
        projectId,
        title: brief.title,
        brief: brief.text,
        cwd: check.repo.path,
        git: {
          repoPath: check.repo.path,
          branch: featureBranch,
          mergeInto: baseBranch,
          baseSha: check.repo.baseSha,
        },
        featureOf: driver.id,
      });
      // A crash before this commit leaves the tree without its record; a retry launches another.
      await harness.commit(async (tx) => {
        await tx.doc(RootRequests, featureRootRequestId(plan.id), { threadId: rootId });
        const driverRow = await tx.doc(ThreadDocs, driver.id, driver.doc);
        driverRow.featureRootId ??= rootId;
      }, context);
      return { kind: "ok", rootId, pi: true };
    }

    const conversation = await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        init: async (tx, conversationId) => {
          const rootId = String(conversationId);
          const at = now();
          const row: ThreadDoc = {
            kind: "head",
            title: brief.title,
            rootId,
            parentId: null,
            forkGroupId: null,
            anchorEntryId: null,
            brief: null,
            mode: "discuss",
            lifecycle: "active",
            archived: false,
            dependsOn: [],
            summary: null,
            dropReason: null,
            createdAt: at,
            repo: check.repo,
            ...(projectId === undefined ? {} : { projectId }),
            featureOf: driver.id,
            featureBranch,
            featureBase: baseBranch,
            lead: "head",
            budget: launchBudget(plan.branches.length),
            ...(waitsOn.length === 0 ? {} : { waitsOn: [...waitsOn] }),
            ...(brief.handoff === undefined
              ? {}
              : {
                  handoff: { goal: brief.handoff.goal, acceptanceBar: brief.handoff.acceptanceBar },
                }),
          };
          await tx.doc(ThreadDocs, rootId, row);
          await applyAgentFor(tx, conversationId, {
            ...agentRole(row, (id) => (id === rootId ? row : projection.thread(id)?.doc)),
          });
          await tx.doc(RootRequests, featureRootRequestId(plan.id), { threadId: rootId });
          await tx.appendEntry(conversationId, {
            kind: FEATURE_BRIEF_ENTRY,
            model: [{ role: "user", content: brief.text, timestamp: at }],
          });
          // Multi-tree Grow FR-T2: `featureRootId` keeps naming the first tree.
          const driverRow = await tx.doc(ThreadDocs, driver.id, driver.doc);
          driverRow.featureRootId ??= rootId;
        },
      },
      context,
    );
    await projection.track(conversation.id);
    return { kind: "ok", rootId: String(conversation.id) };
  }

  // One root create at a time: the record check and the create must not interleave.
  let queue: Promise<unknown> = Promise.resolve();
  function serial<R>(run: () => Promise<R>): Promise<R> {
    const next = queue.then(run);
    queue = next.catch(() => undefined);
    return next;
  }

  return {
    improveRootOf,

    ensureRoot: ({ driverId, plan, brief, waitsOn = [] }) =>
      serial(async () => {
        const driver = projection.thread(driverId);
        const improve = improveRootOf(driverId);
        if (driver === undefined || improve === undefined) {
          return {
            kind: "conflict",
            message: "Only a driver in an Improve root has a feature root",
          };
        }
        // Multi-tree Grow FR-T1: each plan has its own tree, so the record is the retry check.
        const earlier = await harness.snapshot(
          RootRequests,
          featureRootRequestId(plan.id),
          context,
        );
        if (earlier !== undefined) {
          return piRoots?.().isPiRoot(earlier.threadId) === true
            ? { kind: "ok", rootId: earlier.threadId, pi: true }
            : { kind: "ok", rootId: earlier.threadId };
        }
        return createRoot({ driver, improve, plan, brief, waitsOn });
      }),

    treeOf(threadId) {
      const self = projection.thread(threadId)?.doc;
      if (self !== undefined && self.deletedAt === undefined && isFeatureRoot(self)) {
        return { rootId: threadId, projectId: self.projectId };
      }
      if (!isTreeNode(projection, threadId)) return undefined;
      const rootId = projection.thread(threadId)?.doc.rootId;
      const root = rootId === undefined ? undefined : projection.thread(rootId)?.doc;
      if (rootId === undefined || root === undefined) return undefined;
      return { rootId, projectId: root.projectId };
    },

    async stampNode({ nodeId, projectId, branch, chain }) {
      const node = projection.thread(nodeId);
      if (node === undefined || node.doc.skills !== undefined) return;
      const picked = branch.skills ?? [];
      const runFirst = branch.runFirst ?? [];
      // A Build leaf gets only the extensions its plan branch names; project-enabled ones go to
      // Discuss nodes (the HEAD and sub-heads), so a leaf's tool list stays short.
      const enabled =
        projectId === undefined || branch.mode === "build"
          ? []
          : await enabledExtensions(projectId);
      const extensions = [...new Set([...enabled, ...(branch.extensions ?? [])])];
      await harness.commit(async (tx) => {
        const row = await tx.doc(ThreadDocs, nodeId, node.doc);
        if (row.skills !== undefined) return;
        row.skills = { picked: [...picked], runFirst: [...runFirst] };
        row.extensions = extensions;
        if (branch.askUser !== undefined && branch.askUser.length > 0) {
          row.askUser = [...branch.askUser];
        }
        if (branch.model !== undefined) row.modelTier = branch.model;
        if (chain !== undefined) row.chain = { ...chain };
        row.autoStart = true;
      }, context);
    },

    async anchorParent(parentId) {
      const parent = projection.thread(parentId);
      if (parent === undefined) return;
      const { conversationId } = parent;
      await harness.commit(async (tx) => {
        if ((await tx.latestEntryId(conversationId)) !== undefined) return;
        await tx.appendEntry(conversationId, {
          kind: FEATURE_NODE_ANCHOR_ENTRY,
          data: { threadId: parentId },
        });
      }, context);
    },

    async countWave(tx, driverId) {
      const driver = projection.thread(driverId);
      if (driver === undefined) return;
      const row = await tx.doc(ThreadDocs, driverId, driver.doc);
      row.waves = (row.waves ?? 0) + 1;
    },
  };
}

/** The project's enabled extensions: every detected extension the project's switches turn on. */
export function detectedEnabledExtensions({
  projects,
  detect,
}: {
  projects: Pick<ProjectService, "get" | "settings">;
  detect: (projectPath: string) => Promise<readonly { readonly id: string }[]>;
}): EnabledExtensions {
  return async (projectId) => {
    const project = projects.get(projectId);
    const settings = await projects.settings(projectId);
    if (project === undefined || settings === undefined) return [];
    const found = await detect(project.path);
    return found.map((ext) => ext.id).filter((id) => settings.isExtensionEnabled(id));
  };
}
