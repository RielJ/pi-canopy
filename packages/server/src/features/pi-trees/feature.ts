/**
 * Pi-engine trees (option1-rewrite.md R4): their rows in `canopy.sqlite`, the per-project engine
 * switch, the node runtime that runs their sessions on tree hosts, and the outbox that delivers
 * prompts to them. Later slices add routes and the graph projection on top.
 */
import path from "node:path";
import type { NewTreeEngine } from "@pi-canopy/shared/engine/tree-engine";
import type { ServerFeature } from "@/app/feature";
import type { EngineFeature } from "@/features/engine/feature";
import type { PiRootLauncher } from "@/features/feature-roots/launch/feature-launch";
import { type OutboxRuntime, startOutbox } from "@/features/engine/outbox/reconciler";
import { createPiNodeEngine } from "@/features/engine/ports/node-engine-pi";
import type { CanopyTool } from "@/features/engine/tools/canopy-tool";
import { ToolRouter } from "@/features/engine/tools/tool-router";
import type { ThreadsFeature } from "@/features/threads/feature";
import type { PiRootStarter } from "@/features/threads/roots";
import type { PiNodeSends } from "@/features/runs/messaging/pi-node-sends";
import { createPiNodeSends } from "./nodes/node-sends";
import { createPiForks } from "./forks/fork-node";
import type { PiForks } from "@/features/threads/forks/pi-forks";
import type { ProjectedThread } from "@/features/threads/views/projection";
import { late } from "@/lib/late";
import { createDocsRepo, type DocsRepo } from "@/features/store/docs-repo";
import { NodeCards } from "./cards/node-cards";
import { PiChildDocs } from "./children/children";
import { droppedAwareEngine } from "./children/dropped-engine";
import { settleWhenQuiet } from "./children/settle";
import { answerContextHook } from "./context/context-hook";
import {
  createDriverMailbox,
  type DriverMailbox,
  PiDriverMailDocs,
  type SendDriverMail,
} from "./driver/driver-mail";
import { createPiDriverTrees } from "./driver/pi-driver-trees";
import type { PiDriverTrees } from "@/features/feature-roots/driver-trees";
import {
  closedKey,
  closedView,
  createPiTreeClose,
  PiClosedDocs,
  type PiTreeClose,
} from "./close/pi-tree-close";
import { registerEngineRoutes } from "./engine-routes";
import { EngineSwitch } from "./engine-switch";
import {
  createPiGraft,
  featureKey,
  PiFeatureDocs,
  piFeatureProgress,
  type PiGraft,
} from "./graft/pi-graft";
import {
  driverKey,
  PiDriverDocs,
  piMilestoneFeed,
  piMilestoneTree,
} from "./milestones/pi-milestones";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { milestoneWriter, watchMilestoneFeed } from "@/features/improve/driver/milestones";
import { piRootSummaries } from "./views/pi-roots";
import { gitKey, PiGitDocs } from "./worktrees/node-git";
import { landAndNotify } from "./worktrees/node-landing";
import { createLandingLocks } from "@/features/feature-roots/merge/landing";
import { isPiThreadId } from "./ids";
import { launchPiTree, type PiTreeLaunch } from "./nodes/launch";
import { NodeRuntime } from "./nodes/node-runtime";
import { queueInterruptedNote } from "./nodes/node-recovery";
import { sqliteToolCallLog } from "./tool-call-log";
import { piNodeTooling } from "./tools/node-tooling";
import { createStartEditingTool, moveIfPending } from "./editing/start-editing";
import { createPiToolList } from "./tools/tool-list";
import { sqliteTreeStore } from "./tree-store-sqlite";
import { TreeRows, type NodeRow, type TreeRow } from "./tree-rows";
import { buildPiGraph, type PiGraph, piProjectOf } from "./views/pi-projection";
import { prepareNodeFolder } from "./worktrees/node-worktree";
import { backfillNodeUsage, nodeOwner } from "./nodes/node-usage";
import type { UsageSummary } from "@/features/engine/usage/usage-ledger";
import type { RootSummary } from "@pi-canopy/shared/api/views";
import { PiNodeViews } from "./views/pi-thread-view";

export type PiTreesFeature = ServerFeature & {
  /** Available from this feature's `routes` hook on. */
  rows(): TreeRows;
  engines(): EngineSwitch;
  nodes(): NodeRuntime;
  /** Writes a new pi tree and queues its HEAD's brief; the HEAD starts once the outbox sends it. */
  launch(launch: PiTreeLaunch): { tree: TreeRow; head: NodeRow };
  /** Feature-root Launch's pi branch. */
  rootLauncher(): PiRootLauncher;
  /** `POST /roots`'s pi branch: a plain chat whose HEAD is a pi session. */
  rootStarter(): PiRootStarter;
  /** Node transcripts for the sync `thread` topic. */
  views(): PiNodeViews;
  /** Pi trees' canvas nodes and edges. */
  graph(): PiGraph;
  /** A pi tree's project by its root id; undefined for any other id. */
  projectOf(rootId: string): string | undefined;
  /** `listener` runs after a tree or node row changes. */
  subscribe(listener: () => void): () => void;
  /** Pi nodes' approval and ask cards, or undefined before the routes are built. */
  cardsReady(): NodeCards | undefined;
  /** Close and Reopen for pi trees, or undefined before the routes are built. */
  closeReady(): PiTreeClose | undefined;
  /** Merge into base and Clean up for pi trees, or undefined before the routes are built. */
  graftReady(): PiGraft | undefined;
  /** `GET /roots` rows for pi trees, of `projectId` when set; none before the routes are built. */
  rootSummaries(query: { readonly projectId?: string | undefined }): RootSummary[];
  /** A pi node's spend, or undefined for any other id. */
  nodeUsage(id: string): { summary: UsageSummary } | undefined;
  /** The pi trees drivers launched, or undefined before the routes are built. */
  driverTrees(): PiDriverTrees | undefined;
  /** The composer's messages and Stop for pi nodes, or undefined before the routes are built. */
  nodeSends(): PiNodeSends | undefined;
  /** Fork for pi nodes, or undefined before the routes are built. */
  forks(): PiForks | undefined;
};

const MAIL_PREFIX = `${PiDriverMailDocs.kind}/`;

/** The largest Durable thread id, or 0 when there are none. Durable ids are decimal. */
export function legacyMaxTreeId(threads: readonly ProjectedThread[]): number {
  let max = 0;
  for (const thread of threads) {
    const id = Number(thread.id);
    if (Number.isSafeInteger(id) && id > max) max = id;
  }
  return max;
}

export function createPiTreesFeature({
  engine,
  threads,
  taskTools = () => [],
  driverMail,
  newTreeEngine,
  now = Date.now,
}: {
  engine: Pick<
    EngineFeature,
    "name" | "store" | "router" | "background" | "hosts" | "denyLists" | "cards" | "usage"
  >;
  threads: Pick<ThreadsFeature, "name" | "projection">;
  /** The task tools; read when a node opens, since the tasks feature is composed after this one. */
  taskTools?: () => readonly CanopyTool[];
  /** Hands a pi HEAD's message to its driver thread. Absent: the mail waits in the store. */
  driverMail?: SendDriverMail;
  /** The engine of a project with no setting; default `DEFAULT_NEW_TREE_ENGINE`. */
  newTreeEngine?: NewTreeEngine;
  now?: () => number;
}): PiTreesFeature {
  const rows = late<TreeRows>("pi tree rows");
  const engines = late<EngineSwitch>("engine switch");
  const nodes = late<NodeRuntime>("node runtime");
  const outbox = late<OutboxRuntime>("outbox");
  const views = late<PiNodeViews>("pi node views");
  const nodeCards = late<NodeCards>("pi node cards");
  const closer = late<PiTreeClose>("pi tree close");
  const graft = late<PiGraft>("pi graft");
  const driverTrees = late<PiDriverTrees>("pi driver trees");
  const nodeSends = late<PiNodeSends>("pi node sends");
  const forks = late<PiForks>("pi forks");
  let mailbox: DriverMailbox | undefined;
  let stopMail: (() => void) | undefined;
  let docs: DocsRepo | undefined;
  const docsRepo = (): DocsRepo => (docs ??= createDocsRepo({ db: engine.store().db, now }));
  let milestones: { stop(): void } | undefined;
  const driverOf = (rootId: string) => docsRepo().read(PiDriverDocs, driverKey(rootId))?.value;
  const merged = (rootId: string) =>
    docsRepo().read(PiFeatureDocs, featureKey(rootId))?.value.mergeState === "merged";
  const closed = (rootId: string) => docsRepo().read(PiClosedDocs, closedKey(rootId)) !== null;
  /** Docs whose change shows in the graph or the roots list. */
  const SHOWN_DOCS = [PiChildDocs, PiClosedDocs, PiFeatureDocs, PiDriverDocs].map(
    (kind) => `${kind.kind}/`,
  );
  function subscribe(listener: () => void): () => void {
    const stopStore = engine.store().subscribe((changes) => {
      const shown = (change: (typeof changes)[number]) =>
        change.table === "trees" ||
        change.table === "nodes" ||
        change.table === "cards" ||
        (change.table === "docs" && SHOWN_DOCS.some((prefix) => change.key.startsWith(prefix)));
      if (changes.some(shown)) {
        listener();
      }
    });
    // A node's live background runs show as a badge on its card.
    const stopRuns = engine.background().onBadgesChange((sessionKey) => {
      if (isPiThreadId(sessionKey)) listener();
    });
    return () => {
      stopStore();
      stopRuns();
    };
  }
  function graph(): PiGraph {
    const repo = docsRepo();
    const background = engine.background();
    const cards = nodeCards.peek();
    return buildPiGraph(rows.get(), {
      children: (treeId) => repo.list(PiChildDocs, treeId),
      ...(cards === undefined ? {} : { cards }),
      closedOf: (rootId) => {
        const closed = repo.read(PiClosedDocs, closedKey(rootId));
        return closed === null ? undefined : closedView(rootId, closed.value);
      },
      backgroundRuns: (nodeId) => background.badges(nodeId),
    });
  }
  return {
    name: "pi-trees",
    requires: [engine.name, threads.name],
    rows: rows.get,
    engines: engines.get,
    nodes: nodes.get,
    views: views.get,
    cardsReady: nodeCards.peek,
    closeReady: closer.peek,
    graftReady: graft.peek,
    driverTrees: driverTrees.peek,
    nodeSends: nodeSends.peek,
    forks: forks.peek,
    nodeUsage: (id) => {
      if (!isPiThreadId(id)) return undefined;
      if (rows.peek()?.node(id) === undefined) return undefined;
      return { summary: engine.usage().summary(nodeOwner(id)) };
    },
    rootSummaries: (query) => {
      const trees = rows.peek();
      if (trees === undefined) return [];
      const repo = docsRepo();
      return piRootSummaries(
        trees,
        graph(),
        {
          git: (rootId) => repo.read(PiGitDocs, gitKey(rootId, rootId))?.value,
          feature: (rootId) => repo.read(PiFeatureDocs, featureKey(rootId))?.value,
          driver: (rootId) => driverOf(rootId)?.driverId,
        },
        query,
      );
    },
    graph,
    projectOf: (rootId) => piProjectOf(rows.get(), rootId),
    subscribe,
    launch: (launch) => launchPiTree({ rows: rows.get(), docs: docsRepo(), launch, now }),
    rootStarter: () => ({
      runsOnPi: (projectId) => engines.get().forNewTrees(projectId) === "pi",
      start: ({ projectId, title, message, repo }) =>
        launchPiTree({
          rows: rows.get(),
          docs: docsRepo(),
          launch: {
            projectId,
            title,
            ...(message === undefined ? {} : { brief: message }),
            cwd: repo.path,
            role: "plain_root",
            // Build children branch from the checked-out branch and land back on it.
            git: { repoPath: repo.path, branch: repo.baseBranch, baseSha: repo.baseSha },
          },
          now,
        }).head.id,
    }),
    rootLauncher: () => ({
      runsOnPi: (projectId) => engines.get().forNewTrees(projectId) === "pi",
      // A pi tree is addressed by its HEAD's `pt_` id: its decimal tree id can match a Durable root.
      isPiRoot: (rootId) => isPiThreadId(rootId) && rows.get().node(rootId) !== undefined,
      launch: (input) =>
        launchPiTree({
          rows: rows.get(),
          docs: docsRepo(),
          launch: { ...input, role: "feature_head" },
          now,
        }).head.id,
    }),
    routes({ api, harness, paths, log }) {
      const store = engine.store();
      const trees = new TreeRows(store, {
        legacyMaxTreeId: () => legacyMaxTreeId(threads.projection().threads()),
        now,
      });
      rows.set(trees);
      engines.set(new EngineSwitch(store, trees, now, newTreeEngine));
      registerEngineRoutes(api, engines.get);
      let nodeViews: PiNodeViews | undefined;
      const toolList = createPiToolList({
        tasks: taskTools,
        startEditing: createStartEditingTool({ rows: trees, dataDir: paths.dataDir }),
      });
      const toolRouter = late<ToolRouter>("pi tool router");
      const treeStore = sqliteTreeStore({ store, rows: trees, now });
      // Pi build children land on branches no thread tree builds on, so their locks are their own.
      const landingLocks = createLandingLocks();
      const tooling = piNodeTooling({
        list: toolList,
        router: toolRouter.get,
        docs: treeStore,
        now,
        pushPolicy: (nodeId) => nodes.get().pushPolicy(nodeId),
      });
      const runtime = new NodeRuntime({
        rows: trees,
        // A child gets its folder (a build child its own worktree) before its first session.
        prepare: (row) =>
          prepareNodeFolder({ row, rows: trees, store: treeStore, dataDir: paths.dataDir }),
        hosts: () => engine.hosts(),
        router: engine.router(),
        sessionDir: path.join(paths.dataDir, "sessions"),
        denyList: () => engine.denyLists().forHost("tree"),
        log,
        ...tooling,
        handler: (row) => ({
          ...tooling.handler(row),
          hook: async (request, signal) =>
            request.hook === "approval"
              ? { messages: [], ...(await nodeCards.get().approve(request, signal)) }
              : answerContextHook({
                  store: treeStore,
                  row,
                  request,
                  now,
                  onError: (err) =>
                    log.error({ err, nodeId: row.id, hook: request.hook }, "a context hook failed"),
                }),
          dialog: (request, signal) => nodeCards.get().dialog(request, signal),
        }),
        waitsOnCard: (nodeId) => engine.cards().openFor(nodeId).length > 0,
        onEvent: (nodeId, event) => {
          engine.usage().recordEvent(nodeOwner(nodeId), event);
          nodeViews?.onEvent(nodeId, event);
        },
        onOpen: (nodeId) => nodeViews?.onOpen(nodeId),
        onIdle: (nodeId) => {
          void settle(nodeId);
        },
        // The host died mid-run: the next host repairs the file; this note resumes the node.
        onCrashed: (nodeId) => {
          log.warn({ nodeId }, "a pi node's host died mid-run; queued the interrupted note");
          queueInterruptedNote({ store, nodeId, at: now() });
        },
      });
      // A child whose run ended and that waits on nothing is done; the next wave starts. A Discuss
      // child that asked to edit moves into its worktree first and runs on.
      async function settle(nodeId: string): Promise<void> {
        const moved = await moveIfPending({
          nodeId,
          rows: trees,
          docs: treeStore,
          store,
          close: (id) => runtime.close(id),
          now,
        }).catch((err: unknown) => {
          log.error({ err, nodeId }, "moving a pi node into its worktree failed");
          return true;
        });
        if (moved) return;
        await settleWhenQuiet({
          store: treeStore,
          nodeId,
          hasPendingDelivery: (id) => outbox.peek()?.hasPending(id) ?? false,
          land: (id) => {
            const parentId = trees.node(id)?.parentId;
            const parentCwd = parentId === undefined ? undefined : trees.node(parentId)?.cwd;
            return landAndNotify({
              store: treeStore,
              nodeId: id,
              locks: landingLocks,
              ...(parentCwd === undefined ? {} : { parentCwd }),
              now,
              onFailure: (failure) =>
                log.error({ failure, nodeId: id }, "landing a pi child failed"),
            });
          },
        }).catch((err: unknown) => log.error({ err, nodeId }, "settling a pi child failed"));
      }
      nodes.set(runtime);
      const builtViews = new PiNodeViews({
        rows: trees,
        nodes: runtime,
        cards: (nodeId) => engine.cards().openFor(nodeId),
      });
      nodeViews = builtViews;
      views.set(builtViews);
      // A node's dialog cards ride on its thread view.
      engine.cards().onChange((card) => {
        if (card.owner.type === "node") builtViews.cardsChanged(card.owner.nodeId);
      });
      // A node remove_node dropped takes no more messages, and its cards go when it stops.
      const nodeEngine = droppedAwareEngine({
        engine: createPiNodeEngine(runtime),
        reader: treeStore,
        withdrawCards: (nodeId) => engine.cards().withdraw(nodeId),
        frozen: (nodeId) => {
          const node = trees.node(nodeId);
          return node !== undefined && trees.tree(node.treeId)?.archived === true;
        },
        onSkip: (nodeId, requestId) =>
          log.info({ nodeId, requestId }, "skipped a message for a dropped pi node"),
      });
      graft.set(
        createPiGraft({
          rows: trees,
          store: treeStore,
          needsYou: (nodeId) => nodeCards.peek()?.needsYou(nodeId) !== undefined,
          dataDir: paths.dataDir,
        }),
      );
      // FR-M1 for pi trees: the driver chat gets a row when one of its trees launches or ends.
      const needsYou = (nodeId: string) => nodeCards.peek()?.needsYou(nodeId) !== undefined;
      milestones = watchMilestoneFeed({
        feed: piMilestoneFeed({
          rows: () => trees,
          readers: {
            driver: driverOf,
            progress: (rootId) => piFeatureProgress(docsRepo().list(PiChildDocs, rootId), needsYou),
            merged,
            closed,
          },
          ready: () => threads.projection().ready(),
          subscribe,
        }),
        append: milestoneWriter({
          harness,
          projection: threads.projection(),
          context: BACKGROUND_CONTEXT,
          now,
          tree: (rootId) => piMilestoneTree(trees, driverOf, rootId),
        }),
        log,
      });
      driverTrees.set(
        createPiDriverTrees({
          rows: trees,
          store: treeStore,
          readers: {
            driverOf: (rootId) => driverOf(rootId)?.driverId,
            merged,
            closed,
          },
        }),
      );
      if (driverMail !== undefined) {
        const box = createDriverMailbox({
          store: treeStore,
          send: driverMail,
          onError: (err, entryId) =>
            log.warn({ err, entryId }, "a pi HEAD's message to its driver waits for a retry"),
        });
        mailbox = box;
        stopMail = store.subscribe((changes) => {
          if (changes.some((c) => c.table === "docs" && c.key.startsWith(MAIL_PREFIX))) box.poke();
        });
        box.start();
      }
      nodeSends.set(
        createPiNodeSends({ store, rows: trees, reader: treeStore, engine: nodeEngine, now }),
      );
      forks.set(
        createPiForks({
          rows: trees,
          reader: treeStore,
          open: (nodeId) => runtime.ensureOpen(nodeId),
          log,
        }),
      );
      closer.set(
        createPiTreeClose({
          rows: trees,
          store: treeStore,
          engine: nodeEngine,
          closeSession: (nodeId) => runtime.close(nodeId),
          liveChildren: (nodeId) => engine.background().liveCount(nodeId),
          log,
          now,
        }),
      );
      nodeCards.set(
        new NodeCards({
          cards: engine.cards(),
          rows: trees,
          tree: treeStore,
          nodes: () => runtime,
          hosts: () => engine.hosts(),
          now,
        }),
      );
      toolRouter.set(
        new ToolRouter({
          store: treeStore,
          engine: nodeEngine,
          log: sqliteToolCallLog({ store, trees: treeStore, now }),
          toolsFor: (node) => toolList.canopyTools(node.role),
          // The proxy call carries no abort; the hold ends with the card or parks the node.
          approve: ({ nodeId, request }) =>
            nodeCards.get().gate(nodeId, request, new AbortController().signal),
        }),
      );
      // Turns that ended while the server was down are in the session files only.
      // Then take back the sessions hosts kept, so runs that ended meanwhile settle. Backfill first:
      // it reads only nodes whose row still says mid-run.
      backfillNodeUsage({ rows: trees, ledger: engine.usage() })
        .then(
          (added) => {
            if (added > 0) log.info({ added }, "read back pi node usage from session files");
          },
          (err: unknown) => log.error({ err }, "reading back pi node usage failed"),
        )
        .then(() => runtime.reattach())
        .catch((err: unknown) => log.error({ err }, "reattaching pi nodes failed"));
      outbox.set(
        startOutbox({
          store,
          engine: nodeEngine,
          now,
          onError: (err) => log.error({ err }, "pi tree outbox pass failed"),
          onGiveUp: (row, error) =>
            log.warn({ nodeId: row.delivery.nodeId, error }, "pi tree outbox gave up on a message"),
        }),
      );
    },
    close() {
      milestones?.stop();
      stopMail?.();
      mailbox?.stop();
      outbox.peek()?.stop();
      nodes.peek()?.dispose();
    },
  };
}
