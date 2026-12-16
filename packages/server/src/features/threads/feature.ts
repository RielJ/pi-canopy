/**
 * The threads server feature: builds the thread projection and services, then registers each route
 * group from the sub-feature that owns it: views and roots (`views/view-routes`), branch creation and
 * fork groups (`forks/fork-routes`; spec §5.4), the branch lifecycle (`lifecycle/lifecycle-routes`),
 * tags, and `PATCH /threads/:id` (`update/update-routes`). Its harness extension `canopy-threads`
 * holds `write_summary` (FR-16) and `propose_threads` (FR-15).
 */
import type { RoleModels } from "./role-model";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { Models } from "@earendil-works/pi-ai";
import { defineExtension, type Harness } from "@earendil-works/pi-durable";
import {
  DEFAULT_NEEDS_YOU_MODE,
  defaultRunSettingsView,
  type NeedsYouMode,
  type RunSettingsView,
} from "@pi-canopy/shared/threads/run-settings";
import { badRequest } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import { createDigest, type TakeDigest } from "@/features/journal/digest";
import { createJournalStore, type JournalStore } from "@/features/journal/journal-store";
import { launchedBranch } from "@/features/plans/plan-docs";
import { createPlanStore, type PlanStore } from "@/features/plans/plan-store";
import { late } from "@/lib/late";
import { type BranchService, createBranchService } from "./forks/branches";
import { registerForkRoutes } from "./forks/fork-routes";
import {
  createLifecycleService,
  type LifecycleResult,
  type LifecycleService,
} from "./lifecycle/lifecycle-service";
import { registerLifecycleRoutes } from "./lifecycle/lifecycle-routes";
import { startThreadWatches } from "./lifecycle/thread-watches";
import { createThreadProjection, type ThreadProjection } from "./views/projection";
import {
  createProposePlan,
  createProposeThreads,
  createProposeThreadsTool,
  type ProposeCheck,
  type ProposePlan,
  type ProposeThreads,
} from "./forks/propose-threads";
import { createPullService } from "./lifecycle/pull";
import { type ProjectPaths, refuseSendsWhilePathMissing } from "./lifecycle/project-path";
import type { PiForks } from "./forks/pi-forks";
import { createRootService, type PiRootStarter, type RootProjects, type RootTasks } from "./roots";
import { createSplitService, createSplitterExtension, createSplitThreadsTool } from "./forks/split";
import { userInRun } from "./forks/user-turn";
import {
  type DefaultModels,
  effectiveSettings,
  type RunSettingsDefaults,
  runSettingsDefaults,
} from "./run-settings";
import { createSuggestTagsTool } from "./tags/suggest-tags";
import { registerTagRoutes } from "./tags/tag-routes";
import type { GenerateTitle } from "./title/model-title";
import { createThreadNamer, type NameThread } from "./title/thread-namer";
import { createThreadUpdates } from "./update/thread-update";
import { registerUpdateRoutes } from "./update/update-routes";
import { type PiRootList, registerViewRoutes } from "./views/view-routes";
import { chatListItem, listThreads } from "./views/views";
import { ThreadDocs } from "./thread-docs";
import { ownsWithGranted } from "@pi-canopy/shared/threads/plan-structure";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { THREAD_PLANNING_EXTENSION, TREE_LEAD_EXTENSION } from "@/features/runs/agent-for";
import { createAreaReviewer } from "./lifecycle/roll-up/area-review";
import { createJudge, type ReopenChildHandler } from "./lifecycle/judge";
import { createReopenChildTool } from "./lifecycle/reopen-child-tool";
import { createTreeEdits, type TreeEdits } from "./tree-edit/tree-edit";
import { createTreeEditGate, createTreeEditTools } from "./tree-edit/tree-edit-tools";
import { createRollUpTool } from "./lifecycle/roll-up-tool";
import { createBlobStore } from "@/features/context-economy/blob-store";
import { createWriteSummaryTool, type WriteSummaryHandler } from "./write-summary";

/** The threads feature's harness extension (`write_summary`, `propose_threads`). */
export const THREADS_EXTENSION = "canopy-threads";

/** A `ServerFeature` that also hands its projection to later features (M1.6 runs, M1.7 sync). */
export type ThreadsFeature = ServerFeature & {
  /**
   * The projection. Available from this feature's `routes` hook on, so a feature listed after
   * `threads` may call it in its own `routes`; throws before that.
   */
  projection(): ThreadProjection;
  /**
   * A live thread's effective run settings (W10.3): its override, else its HEAD's, else its
   * project's default model, else the canopy global one, else the pi CLI default (F49).
   * Undefined for an unknown or deleted thread. Available from `routes` on, like `projection`.
   */
  settings(threadId: string): RunSettingsView | undefined;
  /**
   * Every live thread's list row, archived subtrees too: `GET /threads?archived=true` across all
   * projects. Available from `routes` on, like `projection`.
   */
  rows(): ChatListItem[];
  /** The pending-plan store (W12) and branch service. Available from `routes` on, like `projection`. */
  plans(): PlanStore;
  branches(): BranchService;
  /** Tree workflow C1: the tree journal store. */
  journal(): JournalStore;
  /** Tree workflow C3: takes a node's journal digest for the tail of its next server input. */
  digest: TakeDigest;
  /**
   * Completes a thread, as `POST /threads/:id/complete` does: with `summary` it goes Done now;
   * without, it starts the `write_summary` turn that ends Done. Waits for the projection.
   * Available from `routes` on, like `projection`.
   */
  complete(input: {
    threadId: string;
    requestId: string;
    summary: string | undefined;
  }): Promise<LifecycleResult>;
  /** Tree workflow K1b: `finish` sets Done through its own tool call. Available from `routes` on. */
  finishDone: WriteSummaryHandler;
  /**
   * Starts a model-written title for a thread whose title is still `firstLineTitle(text)`. Not
   * awaited by callers. Available from `routes` on; a no-op without `titleGenerator`.
   */
  nameThread: NameThread;
};

export type ThreadsFeatureOptions = {
  /** The global Needs-you mode (§12.3). Default `ask_user`. */
  readonly needsYouMode?: () => NeedsYouMode;
  /**
   * The project registry `POST /roots` checks (FR-P3), read on each request. The server composes it
   * from the projects feature. When absent, roots are created without a project: only test
   * servers composed without the projects feature do that.
   */
  readonly projects?: () => RootProjects & ProjectPaths;
  /**
   * The tasks feature, read on each `POST /roots` that starts on an existing task (FR-R9). Absent:
   * such a request is refused as `not_found`.
   */
  readonly tasks?: () => RootTasks | undefined;
  /**
   * A caller-specific check of each `propose_threads` plan (FR-I4: the Improve driver's check),
   * read per call. Unwired: plans are not checked.
   */
  readonly proposeCheck?: () => ProposeCheck | undefined;
  /**
   * The project and canopy global default models (F49), under a root's own model setting. The
   * server composes it from the projects service. Unwired: only the pi CLI default applies.
   */
  readonly defaultModels?: DefaultModels;
  /**
   * Writes titles for new roots without one and new Improve drivers. The server wires
   * `createModelTitleGenerator`; tests stub it. Unwired: placeholders stay, and no model is called.
   */
  readonly titleGenerator?: (models: Pick<Models, "getModel" | "completeSimple">) => GenerateTitle;
  /** Pi trees' `GET /roots` rows, read per request. Unwired: thread trees only. */
  readonly piRoots?: () => PiRootList | undefined;
  /** `POST /roots` in a project whose new trees run on pi. Unwired: every root is Durable. */
  readonly piRootStarter?: () => PiRootStarter | undefined;
  /** `POST /threads/:id/fork` for pi nodes, read per request. Unwired: a pi id is not found. */
  readonly piForks?: () => PiForks | undefined;
};

export function createThreadsFeature(options: ThreadsFeatureOptions = {}): ThreadsFeature {
  const context = BACKGROUND_CONTEXT;
  const needsYouMode = options.needsYouMode ?? (() => DEFAULT_NEEDS_YOU_MODE);
  /** The global level of the run settings; set by `routes`, which has the model config. */
  let globalSettings: () => RunSettingsView = defaultRunSettingsView;
  /** K9: set by `routes` from `config.json` `roleModels`. */
  let roleModels: RoleModels | undefined;
  /** The level under a root's settings: `globalSettings` with the project's default model. */
  const defaults: RunSettingsDefaults = runSettingsDefaults({
    base: () => globalSettings(),
    defaultModels: options.defaultModels,
    roleModels: () => roleModels,
  });
  const projection = late<ThreadProjection>("threads projection");
  const lifecycle = late<LifecycleService>("threads lifecycle");
  let watches: { stop(): void } | undefined;
  /** Set by `routes`; `split_threads` runs only after the Harness opened. */
  const openHarness = late<Harness>("threads harness");
  // Tools run only after the Harness opened, so `routes` has built the service by then.
  const writeSummaryTool = createWriteSummaryTool(() => lifecycle.get().writeSummary);
  const rollUpTool = createRollUpTool(() => lifecycle.get().rollUp);
  const judge = late<ReopenChildHandler>("threads judge");
  const reopenChildTool = createReopenChildTool(judge.get);
  const treeEdits = late<TreeEdits>("threads tree edits");
  const treeEditTools = createTreeEditTools(treeEdits.get);
  const treeEditGate = createTreeEditGate(treeEdits.get, context);
  const propose = late<ProposeThreads>("threads propose_threads");
  const planStore = late<PlanStore>("threads plan store");
  const journalStore = late<JournalStore>("threads journal store");
  const digest = late<TakeDigest>("threads digest");
  const branchService = late<BranchService>("threads branches");
  const proposePlan = late<ProposePlan>("threads propose plan");
  const proposeThreadsTool = createProposeThreadsTool(proposePlan.get, () => roleModels);
  const splitThreadsTool = createSplitThreadsTool({
    propose: propose.get,
    harness: openHarness.get,
    context,
  });
  const splitterExtension = createSplitterExtension(splitThreadsTool);
  const completeThread: ThreadsFeature["complete"] = async (input) => {
    const service = lifecycle.get();
    await projection.get().ready();
    return service.complete(input);
  };
  const suggestTagsTool = createSuggestTagsTool({ projection: projection.get, context });
  let namer: NameThread | undefined;
  const nameThread: NameThread = (input) => namer?.(input) ?? { done: Promise.resolve() };

  return {
    name: "threads",
    projection: projection.get,
    settings(threadId) {
      const built = projection.get();
      const thread = built.thread(threadId);
      if (thread === undefined || thread.doc.deletedAt !== undefined) return undefined;
      return effectiveSettings(built, thread, defaults);
    },
    rows: () => listThreads(projection.get(), { archived: true }, defaults),
    plans: planStore.get,
    branches: branchService.get,
    journal: journalStore.get,
    digest: (threadId) => digest.get()(threadId),
    complete: completeThread,
    finishDone: (input) => lifecycle.get().finishDone(input),
    nameThread,
    harness() {
      return {
        extensions: [
          defineExtension({
            name: THREADS_EXTENSION,
            tools: [writeSummaryTool],
          }),
          // Only a `feature_build` leaf drops it (`agentFor`): leaves report, they do not plan.
          defineExtension({
            name: THREAD_PLANNING_EXTENSION,
            tools: [proposeThreadsTool, suggestTagsTool],
          }),
          // Tree-roles FR-T1: only HEADs and sub-heads select it (`agentFor`).
          defineExtension({
            name: TREE_LEAD_EXTENSION,
            tools: [rollUpTool, reopenChildTool, ...treeEditTools],
            hooks: [treeEditGate],
          }),
        ],
        optionalExtensions: [splitterExtension],
      };
    },
    routes({ api, harness, storage, models, modelConfig, log, paths }) {
      const { defaultModel } = modelConfig;
      ({ roleModels } = modelConfig);
      globalSettings = () => ({
        ...defaultRunSettingsView(),
        model:
          defaultModel === undefined
            ? null
            : { provider: defaultModel.provider, id: defaultModel.id },
        needsYouMode: needsYouMode(),
      });
      const built = createThreadProjection({ harness, log, context });
      projection.set(built);
      journalStore.set(createJournalStore({ harness, storage, context }));
      digest.set(
        createDigest({
          store: journalStore.get,
          thread: (id) => built.thread(id)?.doc,
          ownsOf: (id) => {
            const doc = built.thread(id)?.doc;
            const plan = doc?.planId === undefined ? undefined : planStore.get().get(doc.planId);
            const planned = plan === undefined ? undefined : launchedBranch(plan, id)?.owns;
            return ownsWithGranted({ planned, granted: doc?.ownsGranted });
          },
          moveCursor: async (threadId, at) => {
            await harness.commit(async (tx) => {
              const current = built.thread(threadId)?.doc;
              if (current === undefined) return;
              const doc = await tx.doc(ThreadDocs, threadId, current);
              if ((doc.digestAt ?? 0) < at) doc.digestAt = at;
            }, context);
          },
        }),
      );
      const updates = createThreadUpdates({
        harness,
        projection: built,
        models,
        row: (thread) => chatListItem(built, thread, defaults),
        context,
      });
      const generate = options.titleGenerator?.(models);
      namer =
        generate === undefined
          ? undefined
          : createThreadNamer({
              generate,
              model: (threadId) => {
                const thread = built.thread(threadId);
                if (thread === undefined || thread.doc.deletedAt !== undefined) return undefined;
                return effectiveSettings(built, thread, defaults).model;
              },
              rename: (input) => updates.renameIfTitle(input),
              log,
            });
      const roots = createRootService({
        harness,
        projection: built,
        context,
        nameThread,
        tasks: () => options.tasks?.(),
        pi: () => options.piRootStarter?.(),
      });
      const branches = createBranchService({ harness, projection: built, context });
      const areaReviewer = createAreaReviewer(models, (threadId) => {
        const thread = built.thread(threadId);
        if (thread === undefined) return undefined;
        // K9: a review uses the small model when one is configured.
        return (
          roleModels?.small ?? effectiveSettings(built, thread, defaults).model ?? defaultModel
        );
      });
      const lifecycleService = createLifecycleService({
        harness,
        projection: built,
        context,
        writeSummaryTool,
        rollUpTool,
        areaReview: {
          reviewer: () => areaReviewer,
          judge: judge.get,
        },
        digest: (threadId) => digest.get()(threadId),
      });
      lifecycle.set(lifecycleService);
      judge.set(createJudge({ projection: built, context }));
      treeEdits.set(
        createTreeEdits({
          projection: built,
          lifecycle: lifecycle.get,
          plans: planStore.get,
          context,
          rollUpTool,
        }),
      );
      const pullService = createPullService({ harness, projection: built, context });
      openHarness.set(harness);
      const splitService = createSplitService({ harness, projection: built, context });
      watches = startThreadWatches({
        harness,
        projection: built,
        lifecycle: lifecycleService,
        splitter: {
          extension: splitterExtension,
          tool: splitThreadsTool,
          splitterModel: modelConfig.splitterModel,
        },
        autoCompleteEnabled: (threadId) => {
          const thread = built.thread(threadId);
          if (thread === undefined || thread.doc.deletedAt !== undefined) return false;
          return effectiveSettings(built, thread, defaults).autoComplete;
        },
        log,
        context,
      });
      propose.set(createProposeThreads({ harness, projection: built, branches, context }));
      branchService.set(branches);
      const plans = createPlanStore({ harness, context });
      planStore.set(plans);
      proposePlan.set(
        createProposePlan({
          projection: built,
          plans,
          inUserTurn: (threadId) => userInRun({ harness, projection: built, threadId, context }),
          blobs: createBlobStore({ dataDir: paths.dataDir }),
          ...(options.proposeCheck === undefined ? {} : { check: options.proposeCheck }),
        }),
      );
      // §8: registered before the runs feature serves sends, so a missing folder refuses them.
      refuseSendsWhilePathMissing({ api, projection: built, projects: () => options.projects?.() });

      registerViewRoutes({
        api,
        projection: built,
        roots,
        projects: () => options.projects?.(),
        defaults,
        piRoots: () => options.piRoots?.(),
      });
      registerForkRoutes({
        api,
        branches,
        lifecycle: lifecycleService,
        pull: pullService,
        split: splitService,
        piForks: () => options.piForks?.(),
        ready: () => built.ready(),
      });

      registerLifecycleRoutes({
        api,
        complete: completeThread,
        lifecycle: lifecycleService,
        pull: pullService,
        ready: () => built.ready(),
      });

      registerTagRoutes({ api, updates, invalid: badRequest });
      registerUpdateRoutes({ api, updates });
    },
    close() {
      watches?.stop();
      projection.peek()?.stop();
    },
  };
}
