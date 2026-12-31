/**
 * Trees and threads: records in `canopy.sqlite`, the read model over them, the read routes,
 * `POST /roots`, the sync topics, and the lifecycle (worktrees, cleanup, close, reopen, graft).
 * The feature owns the server's one `ThreadRecords`; other features reach it through `parts()`,
 * because `onChange` only sees writes made through the same instance.
 */
import type { HarnessId } from "@pi-canopy/shared/harness";
import type { CheckCommands, WorktreeSetup } from "@pi-canopy/shared/project-setup/project-setup";
import { contractRoutes } from "@pi-canopy/shared/routes";
import { DEFAULT_BUILD_CAP } from "@pi-canopy/shared/settings/project-settings";
import { ApiRouteError } from "@/app/errors";
import type { ApiEnv, ServerFeature } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { TopicRegistry } from "@/features/sync/topics";
import { createFollowWork } from "@/features/tasks/follow-work";
import type { TaskService } from "@/features/tasks/task-service";
import { registerCardRoutes } from "./cards/card-routes";
import type { AllowedReads } from "./cards/harness-cards";
import type { SkillsAt } from "./children/child-settings";
import { registerChangesRoutes } from "./changes/changes-routes";
import { createAckOnce } from "./create/ack-once";
import { createTreeHandler, type ResolveTreeProject } from "./create/create-tree";
import { createRequestReplays } from "./create/request-replays";
import { createSavedSessions } from "./create/saved-sessions";
import { sessionOfTab } from "./create/session-of-tab";
import { createTabsToTrees } from "./create/tabs-to-trees";
import { type ResolveRepo, resolveRepo as gitResolveRepo } from "./create/resolve-repo";
import { createCompleteNode } from "./finish/complete-node";
import { createDropNode, createDropNodes } from "./finish/drop-nodes";
import { registerFinishRoutes } from "./finish/finish-routes";
import { createSessionFinished, tellStarters } from "./build-choice/session-finished";
import { createSummaryOf } from "./finish/node-summary";
import { createReopenNode } from "./finish/reopen-node";
import { createAddBranch } from "./forks/add-branch";
import { createForkGroups } from "./forks/fork-groups";
import { createSplitRecords } from "./forks/split-records";
import { createSplitThread } from "./forks/split-thread";
import { createForkThread } from "./forks/fork-thread";
import { createSideQuests } from "./forks/side-quest";
import { createFinishNews } from "./build-choice/closing-card";
import { createFeatureCompleteAnswers } from "./build-choice/propose-complete";
import type { TakeSlot } from "./landing/landing-checks";
import { registerMessageRoutes } from "./messages/message-routes";
import { createNodeMessages } from "./messages/send-message";
import { createReviewApprovals } from "./review/review-approvals";
import { createReviewDrafts } from "./review/review-drafts";
import { createApproveReview } from "./review/approve-review";
import { registerReviewRoutes } from "./review/review-routes";
import { createSendReview } from "./review/send-review";
import { registerNeedsYouRoutes } from "./needs-you/needs-you-routes";
import { createReadModel } from "./read-model/read-model";
import { listRows } from "./read-model/rows";
import {
  createTreeLifecycle,
  registerLifecycleRoutes,
  type TreeLifecycle,
} from "./close/lifecycle";
import type { FolderShells } from "./worktrees/shelve-worktrees";
import type { ReadModel } from "./read-model/read-model";
import { createThreadRecords, type ThreadRecords } from "./records/thread-records";
import { createWorktreeRecords } from "./worktrees/worktree-records";
import { registerBackgroundRoutes } from "./sessions/background-routes";
import { createBackgroundSources } from "./sessions/background-sources";
import { createNodeRuntime, type NodeRuntime } from "./sessions/node-runtime";
import { createPullRecords } from "./pulls/pull-records";
import { registerPullRoutes } from "./pulls/pull-routes";
import { createPullSummary } from "./pulls/pull-summary";
import { createReadTranscript } from "./side-panel/node-overview";
import { registerSidePanelRoutes } from "./side-panel/side-panel-routes";
import { createCardStore } from "./cards/card-store";
import { registerMetricsRoutes } from "./metrics/metrics-routes";
import { createTreeCounts } from "./metrics/tree-counts";
import { registerGraphTopic } from "./sync/graph-topic";
import { registerThreadTopic } from "./sync/thread-topic";
import { registerTagRoutes } from "./tags/tag-routes";
import { createDeleteThread } from "./thread-edits/delete-thread";
import { createMoveThread } from "./thread-edits/move-thread";
import { createPatchThread } from "./thread-edits/patch-thread";
import { registerThreadEditRoutes } from "./thread-edits/thread-edit-routes";
import { createNameThread } from "./titles/name-thread";

const threadNotFound = (id: string): ApiRouteError =>
  new ApiRouteError({ status: 404, code: "not_found", message: `No thread ${id}` });

/** The wired pieces other features build on. Available once `routes` has run. */
export interface TreesParts {
  readonly records: ThreadRecords;
  readModel: ReadModel;
  lifecycle: TreeLifecycle;
  /** Node sessions with their role's prompt and tools, and the children they start. */
  nodes: NodeRuntime;
}

export interface TreesFeature extends ServerFeature {
  /** Throws before `routes` has run. */
  parts(): TreesParts;
}

/** What a project's nodes get from its setup (pi-kit PS-4, PS-5). */
export type ProjectSetup = {
  readonly checks: CheckCommands;
  readonly worktree: WorktreeSetup;
  /** Agents of one tree that run at once. */
  readonly buildLimit: number;
};

export function createTreesFeature({
  registry,
  harness,
  resolveRepo = gitResolveRepo,
  topics,
  now = Date.now,
  retryMs,
  resolveProject,
  projectSetup,
  takeSlot,
  allowedReads,
  tasks,
  releaseTab = async () => {},
  skillsAt,
  shells,
}: {
  registry: HarnessRegistry;
  /** The harness `POST /roots` starts a tree on. */
  harness: HarnessId;
  resolveRepo?: ResolveRepo;
  /** The sync socket's topics; the feature registers `thread` and `graph`. Absent: no live sync. */
  topics?: TopicRegistry;
  /** Wall clock for turn durations (F50) and records. */
  now?: () => number;
  /** How often a worktree waiting on a running node is checked again. */
  retryMs?: number;
  /** Finds the project of a `POST /roots` and its defaults. */
  resolveProject?: ResolveTreeProject;
  /** The checks and the worktree setup of the project at `repoPath`. */
  projectSetup?: (repoPath: string) => ProjectSetup | undefined;
  /** Waits for room on the machine before a node's work is checked. */
  takeSlot?: TakeSlot;
  /** What "Always allow" on a read outside the worktree saves to. */
  allowedReads?: AllowedReads;
  /**
   * The task service, for `file_task`, trees that start on a task, and tasks that follow their
   * thread. Called once this feature's routes run, so list the tasks feature before it.
   */
  tasks?: () => TaskService;
  /** Frees the session file of an old Terminal tab before it becomes a tree. */
  releaseTab?: (tabId: string) => Promise<void>;
  /** The skills an agent of a split can be given. */
  skillsAt?: SkillsAt;
  /** Called only once every feature's routes run. */
  shells?: FolderShells;
}): TreesFeature {
  let wired: TreesParts | undefined;
  const closing = new AbortController();
  return {
    name: "trees",
    parts() {
      if (wired === undefined) throw new Error("the trees feature has not registered its routes");
      return wired;
    },
    async routes({ api, store, paths, log }) {
      // The read model shows a harness whose cached health is unavailable as offline (FH-1). Not
      // awaited: pi's probe starts a host, which must not hold up boot.
      for (const id of registry.ids()) {
        registry.checkHealth(id).catch((error: unknown) => {
          log.error({ err: error, harness: id }, "harness health check failed");
        });
      }
      const follow =
        tasks === undefined
          ? undefined
          : createFollowWork({
              tasks,
              records: () => records,
              worktrees: createWorktreeRecords({ store }),
              mergedAt: (treeId) => lifecycle.mergedAt(treeId),
            });
      const records: ThreadRecords = createThreadRecords({ store, onWork: follow?.onWork });
      const lifecycle: TreeLifecycle = createTreeLifecycle({
        store,
        records,
        registry,
        dataDir: paths.dataDir,
        worktreeSetupOf: (repoPath) => projectSetup?.(repoPath)?.worktree,
        shells,
        onMerged: follow?.onMerged,
        log,
        now,
        ...(retryMs === undefined ? {} : { retryMs }),
      });
      const approvals = createReviewApprovals({ store, now });
      const nodes = createNodeRuntime({
        store,
        records,
        registry,
        worktrees: lifecycle.worktrees,
        checksOf: (repoPath) => projectSetup?.(repoPath)?.checks,
        takeSlot,
        limitOf: (repoPath) => projectSetup?.(repoPath)?.buildLimit ?? DEFAULT_BUILD_CAP,
        allowedReads,
        dataDir: paths.dataDir,
        protectedPaths: [paths.configDir, paths.dataDir],
        log,
        now,
        tasks,
        onTurnStarted: (treeId) => approvals.turnStarted(treeId),
        skillsAt,
      });
      const { waits, needsYou } = nodes;
      const pulls = createPullRecords({ store, now });
      const splits = createSplitRecords({ store });
      const news = createFinishNews({
        records,
        isPending: (threadId) => nodes.outbox.isPending(threadId),
      });
      const readModel = createReadModel({
        records,
        registry,
        waits,
        needsYou,
        pulls,
        featureMerge: lifecycle.featureMerge,
        mergedAt: (treeId) => lifecycle.mergedAt(treeId),
        news,
        approvals,
        sleepOf: (threadId) => nodes.sessions.sleepState(threadId),
        workOf: nodes.workClock.workOf,
        log,
      });
      const readTranscript = createReadTranscript({ records, registry });
      const sources = createBackgroundSources({ records, registry });
      if (topics !== undefined) {
        const { outbox } = nodes;
        const forkGroups = createForkGroups({
          records,
          readModel,
          pulls,
          splits,
          outbox,
          readTranscript,
        });
        const { sent } = nodes;
        registerThreadTopic({
          topics,
          records,
          registry,
          readModel,
          forkGroups,
          sent,
          sources,
          log,
          clock: now,
        });
        registerGraphTopic({ topics, records, registry, readModel, log });
      }
      wired = { records, readModel, lifecycle, nodes };
      const replays = createRequestReplays({ store });
      const forkThread = createForkThread({
        records,
        sent: nodes.sent,
        reads: nodes.reads,
        replays,
        sessions: nodes.sessions,
        registry,
        folders: nodes.folders,
        worktrees: lifecycle.worktrees,
        now,
      });
      const addBranch = createAddBranch({ records, replays, scheduler: nodes.scheduler, now });
      const sideQuests = createSideQuests({
        records,
        replays,
        registry,
        readTranscript,
        signal: closing.signal,
        log,
        now,
      });
      const splitThread = createSplitThread({
        records,
        splits,
        registry,
        readTranscript,
        signal: closing.signal,
        log,
        now,
      });
      const nameThread = createNameThread({ records, registry, signal: closing.signal, log });
      const createTree = createTreeHandler({
        records,
        readModel,
        replays,
        resolveRepo,
        harness,
        sessions: nodes.sessions,
        nameThread,
        ...(resolveProject === undefined ? {} : { resolveProject }),
        tasks,
      });
      const summaryOf = createSummaryOf({ records, sessions: nodes.sessions });
      const telling = tellStarters(
        lifecycle,
        createSessionFinished({
          records,
          outbox: nodes.outbox,
          summaryOf,
          featureMerge: lifecycle.featureMerge,
          kick: (treeId) => void nodes.scheduler.kick(treeId),
          log,
        }),
        news,
      );
      registerLifecycleRoutes({ api, lifecycle: { ...lifecycle, ...telling } });
      registerCardRoutes({
        api,
        answers: nodes.answers,
        asks: nodes.asks,
      });
      registerBackgroundRoutes({ api, sources });
      registerNeedsYouRoutes({ api, needsYou });
      registerChangesRoutes({ api, records, readModel, snapshots: nodes.snapshots });
      const once = createAckOnce({ replays });
      const { cleanup } = lifecycle;
      const messages = createNodeMessages({ records, registry, ...nodes, cleanup });
      registerMessageRoutes({ api, once, messages });
      const drafts = createReviewDrafts({ store, now });
      const sendReview = createSendReview({ records, drafts, replays, ...nodes, cleanup });
      const approve = createApproveReview({ records, readModel, approvals, replays });
      registerReviewRoutes({ api, records, drafts, sendReview, approve });
      const patchThread = createPatchThread({ records, ...nodes, cleanup, log });
      const moveThread = createMoveThread({ records, scheduler: nodes.scheduler });
      const savedSessions = createSavedSessions({
        records,
        readModel,
        replays,
        registry,
        resolveProject,
        resolveRepo,
        harness,
        sessions: nodes.sessions,
        unarchive: (id) =>
          cleanup.whileIdle([id], () => {
            records.updateThread({ id, patch: { archived: false } });
          }),
        now,
      });
      registerRoute<typeof contractRoutes.listSavedSessions, ApiEnv>(
        api,
        contractRoutes.listSavedSessions,
        async ({ params }) => ({ sessions: await savedSessions.list(params.id) }),
      );
      registerRoute<typeof contractRoutes.resumeSession, ApiEnv>(
        api,
        contractRoutes.resumeSession,
        ({ params, body }) => savedSessions.resume({ projectId: params.id, body }),
      );
      let tabsMoved: Promise<unknown> = Promise.resolve();
      registerRoute<typeof contractRoutes.sessionOfTab, ApiEnv>(
        api,
        contractRoutes.sessionOfTab,
        async ({ params: { tabId } }) => {
          await tabsMoved;
          const session = sessionOfTab({ store, records, tabId });
          if (session !== undefined) return session;
          const message = `No session for Terminal tab ${tabId}`;
          throw new ApiRouteError({ status: 404, code: "not_found", message });
        },
      );
      const dropNodes = createDropNodes({ records, nodes, lifecycle, log });
      const deleteThread = createDeleteThread({ records, nodes, dropNodes, log });
      const { worktrees } = lifecycle;
      const dropNode = createDropNode({ records, nodes, dropNodes, log });
      const completeNode = createCompleteNode({
        records,
        ...nodes,
        worktrees,
        summaryOf,
        log,
        now,
      });
      const completeAnswers = createFeatureCompleteAnswers({
        records,
        close: telling.close,
        cardOf: async (id) => (await readModel.header(id))?.started?.completeSummary,
        now,
      });
      registerRoute<typeof contractRoutes.confirmFeatureComplete, ApiEnv>(
        api,
        contractRoutes.confirmFeatureComplete,
        ({ params: { id }, body: { requestId } }) =>
          once({
            route: "feature-complete",
            threadId: id,
            requestId,
            work: () => completeAnswers.confirm(id, requestId),
          }),
      );
      registerRoute<typeof contractRoutes.dismissFeatureComplete, ApiEnv>(
        api,
        contractRoutes.dismissFeatureComplete,
        ({ params: { id }, body: { requestId } }) =>
          once({
            route: "feature-complete-dismiss",
            threadId: id,
            requestId,
            work: () => completeAnswers.dismiss(id),
          }),
      );
      registerFinishRoutes({
        api,
        once,
        completeNode,
        dropNode,
        reopenNode: createReopenNode({ records, ...nodes, cleanup }),
      });
      const pullSummary = createPullSummary({
        records,
        pulls,
        splits,
        outbox: nodes.outbox,
        scheduler: nodes.scheduler,
        readTranscript,
        dropNode,
      });
      registerPullRoutes({ api, once, pullSummary });
      registerThreadEditRoutes({
        api,
        once,
        patchThread,
        moveThread,
        deleteThread,
        readModel,
      });
      registerTagRoutes({ api, records, readModel });
      registerSidePanelRoutes({
        api,
        records,
        registry,
        worktrees,
        protectedPaths: [paths.configDir, paths.dataDir],
        configJson: paths.configJson,
        workedMs: nodes.workClock.workedMs,
      });
      registerMetricsRoutes({
        api,
        records,
        cards: createCardStore({ store, records, now }),
        sent: nodes.sent,
        countsOf: createTreeCounts({ store }),
        readTranscript,
      });

      registerRoute<typeof contractRoutes.listTrees, ApiEnv>(
        api,
        contractRoutes.listTrees,
        async ({ query }) => ({
          trees: await readModel.listTrees(
            query.projectId === undefined ? {} : { projectId: query.projectId },
          ),
        }),
      );
      registerRoute<typeof contractRoutes.createTree, ApiEnv>(
        api,
        contractRoutes.createTree,
        ({ body }) => createTree(body),
      );
      registerRoute<typeof contractRoutes.fork, ApiEnv>(
        api,
        contractRoutes.fork,
        ({ params, body }) => forkThread({ threadId: params.id, body }),
      );
      registerRoute<typeof contractRoutes.sideQuest, ApiEnv>(
        api,
        contractRoutes.sideQuest,
        ({ params, body }) => sideQuests.create({ threadId: params.id, body }),
      );
      registerRoute<typeof contractRoutes.split, ApiEnv>(
        api,
        contractRoutes.split,
        ({ params: { id: threadId }, body }) =>
          once({
            route: "split",
            threadId,
            requestId: body.requestId,
            work: (saveReply) => splitThread.split({ threadId, body, saveReply }),
          }),
      );
      registerRoute<typeof contractRoutes.addBranch, ApiEnv>(
        api,
        contractRoutes.addBranch,
        ({ params, body }) => addBranch({ threadId: params.id, body }),
      );
      registerRoute<typeof contractRoutes.listChats, ApiEnv>(
        api,
        contractRoutes.listChats,
        async ({ query }) => ({
          chats: await readModel.listChats({
            ...(query.rootId === undefined ? {} : { rootId: query.rootId }),
            ...(query.projectId === undefined ? {} : { projectId: query.projectId }),
            ...(query.archived === undefined ? {} : { archived: query.archived }),
          }),
        }),
      );
      registerRoute<typeof contractRoutes.threadHeader, ApiEnv>(
        api,
        contractRoutes.threadHeader,
        async ({ params }) => {
          const header = await readModel.header(params.id);
          if (header === undefined) throw threadNotFound(params.id);
          return { header };
        },
      );
      registerRoute<typeof contractRoutes.listRows, ApiEnv>(
        api,
        contractRoutes.listRows,
        async ({ params, query }) => {
          const page = await listRows({
            records,
            registry,
            sent: nodes.sent,
            threadId: params.id,
            query,
          });
          if (page.kind === "no_thread") throw threadNotFound(params.id);
          if (page.kind === "unknown_before") {
            throw new ApiRouteError({
              status: 400,
              code: "bad_request",
              message: `before: no row ${query.before ?? ""} in thread ${params.id}`,
            });
          }
          return { rows: page.rows, more: page.more };
        },
      );
      await lifecycle.start();
      nodes.start();
      sideQuests.start();
      splitThread.start();
      const moveTabs = createTabsToTrees({
        store,
        records,
        registry,
        harness,
        sessions: nodes.sessions,
        resolveRepo,
        releaseTab,
        log,
      });
      // Not awaited: listing the saved sessions starts a host, which must not hold up boot.
      tabsMoved = moveTabs().catch((err: unknown) =>
        log.error({ err }, "Terminal tabs did not become sessions"),
      );
    },
    async close() {
      closing.abort();
      wired?.lifecycle.stop();
      await wired?.nodes.stop();
      await registry.shutdown();
    },
  };
}
