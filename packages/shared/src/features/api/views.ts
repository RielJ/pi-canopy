import { z } from "zod";
import { PendingApprovalSchema } from "../threads/approval";
import { BackgroundRunBadgeSchema } from "../contract/background-runs/background-runs";
import { OpenAskViewSchema } from "../journal/messaging";
import { GateViewSchema } from "../gate/gate";
import { ForkGroupStateSchema } from "../threads/fork-group";
import {
  RepoSchema,
  ThreadKindSchema,
  ThreadLifecycleSchema,
  ThreadModeSchema,
} from "../threads/thread-fields";
import {
  THREAD_STATUS_PRECEDENCE,
  ThreadStatusSchema,
  formatThreadStatus,
} from "../threads/thread-status";
import { RunSettingsViewSchema } from "../threads/run-settings";
import { PlanBranchKeySchema, PlanBranchSchema } from "../threads/plan";
import { ShortIdSchema } from "../threads/short-id";
import {
  CloseOutcomeSchema,
  FeatureCleanupStateSchema,
  FeatureMergeStateSchema,
} from "../threads/thread-doc";
import { TagSchema } from "../threads/tags";
import { TreeHealthSchema } from "../threads/thread-doc";
import { TreeBudgetSchema } from "../tree-metrics/tree-budget";

/** A model from auth.json credentials (§6.5). No credential data, ever (§8). */
export const ModelInfoSchema = z.object({
  provider: z.string(),
  id: z.string(),
  name: z.string(),
  shortName: z.string(),
  contextWindow: z.int().min(1),
  maxTokens: z.int().min(1),
  reasoning: z.boolean(),
});
export type ModelInfo = z.infer<typeof ModelInfoSchema>;

/** Status kinds keyed to counts. Missing keys mean 0. */
const StatusCountsSchema = z.partialRecord(z.enum(THREAD_STATUS_PRECEDENCE), z.int().min(0));

/**
 * A branch's completion turn (W6.1, §12.3), on the fork branch row and the chat-list row. Absent
 * when no completion turn is running or failed.
 * - `running`: the summary runs in the background (the status is `completing` while its run works).
 * - `failed`: the turn ended without `write_summary` (or errored, or was aborted). The row offers
 *   Retry, which is `POST /threads/:id/complete` with a new `requestId`; it clears the failure.
 */
export const CompletionViewSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("running") }),
  z.object({ state: z.literal("failed"), error: z.string() }),
]);
export type CompletionView = z.infer<typeof CompletionViewSchema>;

/**
 * A build message waiting for its run (W7.2): the text and how many images were attached. The chat
 * shows it as a dimmed user bubble with "Queued #n" (the status) and Cancel (`POST
 * /threads/:id/abort`). When the run starts the server submits it as the normal first message of the
 * run, and the thread's row no longer carries it, so there is never a duplicate.
 */
export const QueuedMessageSchema = z.object({
  text: z.string(),
  imageCount: z.int().min(0),
});
export type QueuedMessage = z.infer<typeof QueuedMessageSchema>;

/** FR-I12: a driver's feature root nodes (HEAD excluded) by derived status. */
export const DriverProgressSchema = z.object({
  /** Live nodes whose status is `done`. */
  done: z.int().min(0),
  /** Live nodes that were not dropped. */
  total: z.int().min(0),
  /** Live nodes whose status is `needs_you`. */
  needsYou: z.int().min(0),
  /**
   * Live nodes that were dropped (`landsNothing`), absent when none. They count toward neither
   * `total` nor `done`: a dropped node lands nothing on the feature branch.
   */
  dropped: z.int().min(1).optional(),
});
export type DriverProgress = z.infer<typeof DriverProgressSchema>;

/** A feature root's feature (loop factory FR-I6, FR-M3, FR-M4), on its `RootSummary`. */
export const FeatureRootViewSchema = z.object({
  /** The driver thread whose first Launch created the root. Absent on a promoted root (tree-roles FR-R3). */
  of: z.string().min(1).optional(),
  /** `canopy/feat-<slug>`. */
  branch: z.string().min(1),
  /** The branch Merge into base targets, e.g. `main`. Absent: none other than `branch` is known. */
  base: z.string().min(1).optional(),
  /** Merge into the base branch (FR-M3). */
  mergeState: FeatureMergeStateSchema,
  /** `mergeState: conflict` only: the conflicting repo-relative files. */
  conflictFiles: z.array(z.string()).optional(),
  /** The Clean up offer (FR-M4). Absent: not offered yet. */
  cleanup: FeatureCleanupStateSchema.optional(),
  /** Thread-structure FR-C1: the HEAD leads the feature. Absent: driver-led. */
  lead: z.literal("head").optional(),
  /**
   * HEAD-led only (FR-L4): the HEAD marked the feature done with this summary, and Merge into base
   * waits for you. Absent: not done, or the HEAD got feedback since.
   */
  doneSummary: z.string().min(1).optional(),
  /**
   * The feature's nodes (HEAD excluded) by status. Merge into base waits until every one is
   * completed and none needs you (`featureMergeBlocker`).
   */
  progress: DriverProgressSchema,
  /**
   * Tree workflow U4b: a base merge that conflicts, and other trees whose branches conflict with
   * this one. Absent: nothing found.
   */
  health: TreeHealthSchema.optional(),
  /** Tree workflow K10: the tree's spend and its launch estimate. Absent: not tracked. */
  budget: TreeBudgetSchema.optional(),
});
export type FeatureRootView = z.infer<typeof FeatureRootViewSchema>;

/**
 * A HEAD-led feature's state, from the projection (no model call). `waiting`: its `waitsOn` trees
 * have not all merged (multi-tree Grow FR-W3). `blocked`: one of them was closed (FR-W6).
 */
export const FeatureStatusSchema = z.enum([
  "waiting",
  "blocked",
  "running",
  "needs_you",
  "done",
  "merged",
]);
export type FeatureStatus = z.infer<typeof FeatureStatusSchema>;

/** One tree a driver launched (multi-tree Grow FR-V1). */
export const DriverTreeSchema = z.object({
  rootId: z.string().min(1),
  title: z.string(),
  status: FeatureStatusSchema,
  progress: DriverProgressSchema,
  /** The trees this one waits for, until it is released. Empty: it does not wait. */
  waitsOn: z.array(z.object({ rootId: z.string().min(1), title: z.string() })),
});
export type DriverTree = z.infer<typeof DriverTreeSchema>;

/** A driver's fields (loop factory FR-I2, FR-I7, FR-I8, FR-I12), on its `ChatListItem`. */
export const DriverViewSchema = z.object({
  /** The feature root its first Launch created. Absent before it. */
  featureRootId: z.string().min(1).optional(),
  /** Launches since your last message (FR-I7, FR-I10). */
  waves: z.int().min(0),
  /** Wakes on feature-root node events (FR-I8). */
  autoWake: z.boolean(),
  /** Present once the feature root exists. */
  progress: DriverProgressSchema.optional(),
  /**
   * Thread-structure FR-D1: a HEAD-led feature's state, from the projection (no model call).
   * Absent for a driver-led feature or before launch.
   */
  featureStatus: FeatureStatusSchema.optional(),
  /**
   * Multi-tree Grow FR-V1: every live tree the driver launched, oldest first. `featureRootId`,
   * `progress` and `featureStatus` describe the first one. Absent before the first launch.
   */
  trees: z.array(DriverTreeSchema).optional(),
});
export type DriverView = z.infer<typeof DriverViewSchema>;

/** A driver's Feature complete card waiting for `POST /threads/:id/feature-complete` (FR-I11). */
export const PendingCompletionViewSchema = z.object({ summary: z.string().min(1) });
export type PendingCompletionView = z.infer<typeof PendingCompletionViewSchema>;

/**
 * A closed tree (`POST /threads/:id/close-tree`), on every row in it: the root HEAD, its nodes, and a
 * feature's driver with the driver's subtree. Absent while the tree is open.
 */
export const ClosedTreeViewSchema = z.object({
  /** The closed root HEAD; on a driver's row, its feature root. */
  rootId: z.string().min(1),
  outcome: CloseOutcomeSchema,
  reason: z.string().nullable(),
  at: z.number(),
});
export type ClosedTreeView = z.infer<typeof ClosedTreeViewSchema>;

/** One root in `GET /roots` (W1, FR-1), with summary counts. */
export const RootSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  repo: RepoSchema,
  /**
   * `repo.baseSha` abbreviated for the root's header subline, `about <sha>` (W10.6). Absent: the
   * base commit is unknown (a pi tree launched without git).
   */
  baseShortSha: z.string().min(1).optional(),
  createdAt: z.number(),
  /** Newest entry time across the root's threads (epoch ms). */
  lastActivityAt: z.number(),
  /** Live (not deleted) threads in the root, the HEAD included. */
  threadCount: z.int().min(0),
  statusCounts: StatusCountsSchema,
  /** W13.1: present only on the Improve root. */
  system: z.literal("improve").optional(),
  /** The root's project (loop factory FR-P3, AC-P1). Absent on a root from before LF. */
  projectId: z.string().min(1).optional(),
  /** Present only on a feature root (FR-I6). */
  feature: FeatureRootViewSchema.optional(),
  /** Present only when the root's HEAD is archived: the tree is put away, off All roots. */
  archived: z.literal(true).optional(),
  /** Present only when the tree is closed. */
  closed: ClosedTreeViewSchema.optional(),
});
export type RootSummary = z.infer<typeof RootSummarySchema>;

/**
 * Spec §3: the nearest archived thread strictly above a row. Archive hides a subtree, so a row with
 * one is put away even when its own `archived` is false. Present only on such rows, which the lists
 * return only with `archived=true`.
 */
export const ArchivedAncestorSchema = z.object({ id: z.string().min(1), title: z.string() });
export type ArchivedAncestor = z.infer<typeof ArchivedAncestorSchema>;

/** One row of the chat list, `GET /threads` (FR-33). Sorted by `lastActivityAt`, newest first. */
export const ChatListItemSchema = z.object({
  id: z.string(),
  rootId: z.string(),
  parentId: z.string().nullable(),
  kind: ThreadKindSchema,
  title: z.string(),
  mode: ThreadModeSchema,
  lifecycle: ThreadLifecycleSchema,
  archived: z.boolean(),
  archivedAncestor: ArchivedAncestorSchema.optional(),
  /** Present only in a closed tree. */
  closed: ClosedTreeViewSchema.optional(),
  /** User and assistant messages. */
  messageCount: z.int().min(0),
  status: ThreadStatusSchema,
  /** The branch's completion turn; absent when none is running or failed. */
  completion: CompletionViewSchema.optional(),
  /**
   * The thread's brief (W4.3, W5.1): a side quest's, once its parent agent wrote it, or a
   * proposal's. Absent while none exists, including while a side quest's brief is being written.
   */
  brief: z.string().optional(),
  /**
   * The build message waiting in the queue (W7.2), queued or off-queue (W10.3). Present only while
   * the build waits; absent once its run starts, after Cancel, and on every other thread. Not on the
   * graph topic: refetch `GET /threads` after a build send and when the live status leaves `queued`.
   */
  queuedMessage: QueuedMessageSchema.optional(),
  /** Threads this one waits on (FR-11): any live thread in the same root. */
  dependsOn: z.array(z.string()),
  /** Threads whose summaries this thread pulled as `canopy.pulled_summary` entries (W10.2). */
  pulledFrom: z.array(z.string()),
  /** The effective run settings (W10.3): thread override, else root, else global default. */
  settings: RunSettingsViewSchema,
  /** Newest entry time (epoch ms). */
  lastActivityAt: z.number(),
  /**
   * Shortest unique prefix of `id` across every live thread in every root, at least
   * `MIN_SHORT_ID_LENGTH` chars (W11.1, `shortIds`). Resolves `thread:<shortId>` links (W12.5).
   * Optional until the M5 server sets it on every row.
   */
  shortId: ShortIdSchema.optional(),
  /** User-set tags (FR-11a). Absent reads as `[]`. */
  tags: z.array(TagSchema).optional(),
  /** Agent-suggested tags waiting for Accept or Dismiss (FR-11a). Absent reads as `[]`. */
  suggestedTags: z.array(TagSchema).optional(),
  /** Starts by itself when Ready (FR-12a). Absent reads as false. */
  autoStart: z.boolean().optional(),
  /**
   * The project of the thread's root (loop factory FR-P3, AC-P1): the web redirects `/p/<other>/…`
   * to it. Absent when the root is from before LF.
   */
  projectId: z.string().min(1).optional(),
  /** Present only on a driver (FR-I2). */
  driver: DriverViewSchema.optional(),
  /**
   * Present only on an active driver whose newest `propose_complete` waits for confirmation
   * (FR-I11). Gone once the driver is Done.
   */
  pendingCompletion: PendingCompletionViewSchema.optional(),
  /**
   * The task this thread has taken (tracker FR-T3). The web reads its kind, slug and unblocks from
   * the live tasks topic (`useTasks`), so they stay current without a thread refetch.
   */
  taskId: z.string().min(1).optional(),
});
export type ChatListItem = z.infer<typeof ChatListItemSchema>;

/** FR-33 chips: `Branch` for non-roots, then the status chip text. */
export function chatListChips(item: Pick<ChatListItem, "kind" | "status">): string[] {
  const status = formatThreadStatus(item.status);
  return item.kind === "head" ? [status] : ["Branch", status];
}

/** A graph node with derived fields (FR-3, FR-13, FR-14). */
export const GraphNodeSchema = z.object({
  id: z.string(),
  rootId: z.string(),
  parentId: z.string().nullable(),
  forkGroupId: z.string().nullable(),
  kind: ThreadKindSchema,
  /** FR-3 card label: HEAD for heads, DRAFT with no user or assistant messages, else THREAD. */
  label: z.enum(["HEAD", "DRAFT", "THREAD"]),
  title: z.string(),
  /** Thread-structure FR-G4: the first non-blank line of the brief. Absent without a brief. */
  goal: z.string().min(1).optional(),
  /** Thread-structure FR-G6: how many times its parent reopened it. Absent at zero. */
  reopens: z.int().positive().optional(),
  mode: ThreadModeSchema,
  lifecycle: ThreadLifecycleSchema,
  archived: z.boolean(),
  /**
   * Archived itself or under an archived ancestor (spec §3): the subtree is put away. Badges and
   * counts skip such nodes.
   */
  archivedInTree: z.boolean(),
  /** Present only in a closed tree. */
  closed: ClosedTreeViewSchema.optional(),
  status: ThreadStatusSchema,
  /** Short model name for the card footer; null when none is configured yet. */
  modelShortName: z.string().nullable(),
  /** FR-13. Shown only when > 0 and the thread is not Done. */
  unblocks: z.int().min(0),
  lastActivityAt: z.number(),
  /** Same as `ChatListItem.shortId`. Optional until the M5 server sets it. */
  shortId: ShortIdSchema.optional(),
  /**
   * The node's number in its tree: the HEAD is 1 and the other nodes follow in creation order.
   * Deleted nodes keep theirs, so a number never moves to another node. The card shows it as
   * `#N`, and so do `unblocks` and the waiting hover. Absent: the card shows `shortId`.
   */
  number: z.int().positive().optional(),
  /**
   * The threads this node waits on, by the rule its status came from: open dependencies
   * (`waiting_on_sibling`), unsettled children (`waiting`), the node or parent an ask went to.
   * Absent: it waits on none.
   */
  waitingOn: z.array(z.string().min(1)).min(1).optional(),
  /** User-set tags (FR-11a), for the card and the tag filter. Absent reads as `[]`. */
  tags: z.array(TagSchema).optional(),
  /** Starts by itself when Ready (FR-12a). Absent reads as false. */
  autoStart: z.boolean().optional(),
  /** Same as `ChatListItem.taskId` (tracker FR-G2). */
  taskId: z.string().min(1).optional(),
  /** Tool calls waiting for the user's approval (`threads/approval.ts`). Absent when none waits. */
  approvals: z.array(PendingApprovalSchema).min(1).optional(),
  /** The ask between nodes this node is parked on (C5b). Absent when none is open. */
  ask: OpenAskViewSchema.optional(),
  /** Tree workflow U1: the latest code gate on `finish()`. Absent: none ran. */
  gate: GateViewSchema.optional(),
  /**
   * Background runs this node started that still have a member running (option1-rewrite.md
   * S42b), oldest first. Members are never graph nodes. Absent when none is live.
   */
  backgroundRuns: z.array(BackgroundRunBadgeSchema).min(1).optional(),
  /**
   * Tree workflow U6: the node's place in a chain of Build nodes sharing one worktree, counted
   * from 1. `after`: the first earlier node that is not Done yet. Absent: not in a chain.
   */
  chain: z
    .object({
      step: z.int().positive(),
      of: z.int().min(2),
      after: z.object({ id: z.string().min(1), title: z.string() }).optional(),
    })
    .optional(),
  /**
   * Multi-tree Grow FR-V3: on a root HEAD that waits for other trees, why it has not started.
   * `waiting` names the unmerged blockers, `blocked` the ones closed without merging. The graph
   * draws no edge to them. Absent once released, or on a tree that waits for nothing.
   */
  waitsFor: z
    .object({
      status: z.enum(["waiting", "blocked"]),
      trees: z.array(z.object({ rootId: z.string().min(1), title: z.string() })).min(1),
    })
    .optional(),
});
export type GraphNode = z.infer<typeof GraphNodeSchema>;

/** Graph edge: `parent` (solid, parent → child) or `dependency` (dashed, dependency → dependent). */
export const GraphEdgeSchema = z.object({
  id: z.string(),
  kind: z.enum(["parent", "dependency"]),
  source: z.string(),
  target: z.string(),
});
export type GraphEdge = z.infer<typeof GraphEdgeSchema>;

/** A thread named by id, with its title for display. */
export const ThreadRefSchema = z.object({ id: z.string().min(1), title: z.string() });
export type ThreadRef = z.infer<typeof ThreadRefSchema>;

/**
 * The latest Split with AI request on a fork group (W10.4). Absent when none ran, or once the
 * latest one succeeded (its drafts are the group's branches).
 * - `running`: the splitter works in the background; the card shows "Splitting…".
 * - `failed`: the card shows `error` and Retry, which is `POST /threads/:id/split` again with a new
 *   `requestId`. `requestId` is the failed request's.
 */
export const SplitViewSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("running") }),
  z.object({ state: z.literal("failed"), error: z.string(), requestId: z.string().min(1) }),
]);
export type SplitView = z.infer<typeof SplitViewSchema>;

/** One branch row of a transcript group card (FR-8). */
export const ForkBranchViewSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  /** Branches are forks or side quests, never heads (FR-2, FR-3). */
  kind: ThreadKindSchema.exclude(["head"]),
  /** Derived by the server's `deriveStatus` (FR-12); the row's status chip. */
  status: ThreadStatusSchema,
  /**
   * Whether the row shows an enabled Complete button: true when `POST /threads/:id/complete` would
   * start a completion turn now. The server decides; the client only renders it.
   */
  canComplete: z.boolean(),
  /** The branch's completion turn; absent when none is running or failed. */
  completion: CompletionViewSchema.optional(),
  /** The branch's summary, once it is Done (W10.5: the row's collapsed Summary). */
  summary: z.string().optional(),
  /** Whether the row shows Reopen: true when `POST /threads/:id/reopen` would reopen it (W10.5). */
  canReopen: z.boolean(),
  /** Whether the parent pulled this branch's summary as a `canopy.pulled_summary` entry (W10.5). */
  pulled: z.boolean(),
  /** The branch's dependencies with their titles, in `dependsOn` order: "Waits on: A, B" (W10.5). */
  waitsOn: z.array(ThreadRefSchema),
  /**
   * Thread-structure FR-R4: the fresh branch that replaced this dropped branch after its rebase
   * conflicted. The row links to it.
   */
  replacedBy: ThreadRefSchema.optional(),
});
export type ForkBranchView = z.infer<typeof ForkBranchViewSchema>;

/**
 * A fork group as the parent transcript renders it (FR-8): the card sits at `anchorEntryId` and
 * shows "Fork · settled/total settled", a `state` chip, and one row per branch in group order.
 * Add branch and Cancel fork apply while `state` is `open`. Everything the card and the FR-10
 * composer banner need is here; no second lookup.
 */
export const ForkGroupViewSchema = z
  .object({
    id: z.string().min(1),
    anchorEntryId: z.string().min(1),
    state: ForkGroupStateSchema,
    /** Branches with lifecycle `completed` or `dropped` (FR-9, `isSettledLifecycle`). */
    settled: z.int().min(0),
    /** Every branch in the group; equals `branches.length`. */
    total: z.int().min(0),
    branches: z.array(ForkBranchViewSchema),
    /** The latest split on this group (W10.4). */
    split: SplitViewSchema.optional(),
  })
  .refine((g) => g.total === g.branches.length, {
    message: "total must equal the number of branches",
    path: ["total"],
  })
  .refine((g) => g.settled <= g.total, {
    message: "settled must not exceed total",
    path: ["settled"],
  });
export type ForkGroupView = z.infer<typeof ForkGroupViewSchema>;

// ---- W11.1 tracker ----

/**
 * One Tracker row (W11.1), from `GET /tracker`. The server computes it; the web filters it with the
 * W8 graph filter plus root and tag, and sorts it (status rank by `THREAD_STATUS_PRECEDENCE`, then
 * `lastActivityAt` newest first; or `lastActivityAt`; or `createdAt`).
 */
export const TrackerRowSchema = z.object({
  id: z.string().min(1),
  shortId: ShortIdSchema,
  rootId: z.string().min(1),
  /** Shown in the meta line when the tracker shows every root. */
  rootTitle: z.string(),
  parentId: z.string().nullable(),
  kind: ThreadKindSchema,
  title: z.string(),
  mode: ThreadModeSchema,
  lifecycle: ThreadLifecycleSchema,
  archived: z.boolean(),
  archivedAncestor: ArchivedAncestorSchema.optional(),
  /** Present only in a closed tree. */
  closed: ClosedTreeViewSchema.optional(),
  status: ThreadStatusSchema,
  tags: z.array(TagSchema),
  /** Short ids of this thread's dependencies that are not Done, in `dependsOn` order. */
  waitsOn: z.array(ShortIdSchema),
  autoStart: z.boolean(),
  /** User and assistant messages, as `ChatListItem.messageCount`. */
  messageCount: z.int().min(0),
  createdAt: z.number(),
  lastActivityAt: z.number(),
});
export type TrackerRow = z.infer<typeof TrackerRowSchema>;

// ---- W11.2 next ----

/** Next groups in display order (W11.2). */
export const NEXT_GROUPS = [
  "needs-you",
  "failed",
  "behind-dep",
  "plan",
  "ready",
  "replaced",
] as const;
export const NextGroupSchema = z.enum(NEXT_GROUPS);
export type NextGroup = z.infer<typeof NextGroupSchema>;

/** The thread a Next row is about (for `plan`, the thread whose agent proposed it). */
const NextRowBase = z.object({
  threadId: z.string().min(1),
  shortId: ShortIdSchema,
  rootId: z.string().min(1),
  title: z.string(),
  /** Rows sort oldest first by this within a group. */
  lastActivityAt: z.number(),
  /** The row's meta line, written by the server. */
  meta: z.string(),
});

/**
 * One Next row (W11.2), discriminated by `group`. `meta` per group:
 * - `needs-you`: first line of the last assistant message, or the recorded merge conflict.
 * - `failed`: the failure reason.
 * - `behind-dep`: the dependency that moved (also in `dependency`).
 * - `plan`: "Plan: N branches". The row opens the chat at the plan card (`toolCallId`).
 * - `ready`: the brief's first line, or "". Ready threads with `autoStart` are not listed. The row
 *   has Start (`POST /threads/:id/start`).
 * - `replaced`: a notice (thread-structure FR-R4, §11 Q3) on a fresh branch that replaced the
 *   dropped waiter in `replaced`, because merging its blocker's fix conflicted. Listed until the
 *   fresh branch is Done.
 */
export const NextRowSchema = z.discriminatedUnion("group", [
  NextRowBase.extend({ group: z.literal("needs-you") }),
  NextRowBase.extend({ group: z.literal("failed") }),
  NextRowBase.extend({
    group: z.literal("behind-dep"),
    dependency: z.object({ id: z.string().min(1), shortId: ShortIdSchema, title: z.string() }),
  }),
  NextRowBase.extend({
    group: z.literal("plan"),
    planId: z.string().min(1),
    toolCallId: z.string().min(1),
    branchCount: z.int().min(1),
  }),
  NextRowBase.extend({ group: z.literal("ready") }),
  NextRowBase.extend({
    group: z.literal("replaced"),
    replaced: z.object({ id: z.string().min(1), shortId: ShortIdSchema, title: z.string() }),
  }),
]);
export type NextRow = z.infer<typeof NextRowSchema>;

/**
 * Next rows in display order: groups in `NEXT_GROUPS` order, oldest first by `lastActivityAt`
 * within a group. Pure; the server sends rows already sorted, this is for tests and the web store.
 */
export function sortNextRows(rows: readonly NextRow[]): NextRow[] {
  return rows.toSorted(
    (a, b) =>
      NEXT_GROUPS.indexOf(a.group) - NEXT_GROUPS.indexOf(b.group) ||
      a.lastActivityAt - b.lastActivityAt,
  );
}

// ---- W12 plans ----

/** A plan dependency as the card shows it: another branch of the plan, or a live thread. */
export const PlanDependencyViewSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("branch"), key: PlanBranchKeySchema }),
  /** `title` and `shortId` are null when the thread was deleted after the plan was made. */
  z.object({
    kind: z.literal("thread"),
    threadId: z.string().min(1),
    shortId: ShortIdSchema.nullable(),
    title: z.string().nullable(),
  }),
]);
export type PlanDependencyView = z.infer<typeof PlanDependencyViewSchema>;

/** One branch of a plan card (W12.2). */
export const PlanBranchViewSchema = PlanBranchSchema.extend({
  dependsOn: z.array(PlanDependencyViewSchema),
});
export type PlanBranchView = z.infer<typeof PlanBranchViewSchema>;

/**
 * A launched branch with its live thread (W12.3). `thread` is null when the thread was deleted
 * after Launch.
 */
export const LaunchedPlanBranchViewSchema = PlanBranchViewSchema.extend({
  thread: z
    .object({
      id: z.string().min(1),
      rootId: z.string().min(1),
      shortId: ShortIdSchema,
      status: ThreadStatusSchema,
    })
    .nullable(),
});
export type LaunchedPlanBranchView = z.infer<typeof LaunchedPlanBranchViewSchema>;

const PlanViewBase = z.object({
  id: z.string().min(1),
  threadId: z.string().min(1),
  /** The card renders at this `propose_threads` tool call. */
  toolCallId: z.string().min(1),
  createdAt: z.number(),
  updatedAt: z.number(),
  /**
   * Multi-tree Grow FR-V4: the plans whose trees must merge before this one starts, each with its
   * tree's title once launched, else its first node's. Absent: it starts at launch.
   */
  after: z.array(z.object({ planId: z.string().min(1), title: z.string() })).optional(),
});

/**
 * A plan card (W12.2–3), discriminated by `state`:
 * - `pending`: Launch N branches, Edit plan, Discard.
 * - `discarded`: "Plan discarded (N branches)" with Restore.
 * - `launched`: each branch with its live status.
 */
export const PlanViewSchema = z.discriminatedUnion("state", [
  PlanViewBase.extend({
    state: z.literal("pending"),
    branches: z.array(PlanBranchViewSchema),
    /**
     * W12.6: the recommendations the plan breaks, read when the card is built. The card lists them
     * and Launch sends them back as `confirmedWarnings`. Absent: the plan keeps them all.
     */
    warnings: z.array(z.string()).optional(),
  }),
  PlanViewBase.extend({ state: z.literal("discarded"), branches: z.array(PlanBranchViewSchema) }),
  PlanViewBase.extend({
    state: z.literal("launched"),
    branches: z.array(LaunchedPlanBranchViewSchema),
  }),
]);
export type PlanView = z.infer<typeof PlanViewSchema>;
/** A plan the user can still edit, discard or launch (W12.3). */
export type PendingPlanView = Extract<PlanView, { state: "pending" }>;

/** FR-10 composer banner: shown while the parent has an open fork group. */
export type ComposerBanner = {
  readonly kind: "waiting_on_branches";
  readonly groupId: string;
  /** Branches of the open group that are not settled. */
  readonly openBranches: number;
};

/**
 * The FR-10 banner for a parent, computed from its `thread.forks` groups: the open group's
 * `total - settled`, or null when no group is open (FR-7 allows at most one).
 */
export function composerBanner(groups: readonly ForkGroupView[]): ComposerBanner | null {
  const open = groups.find((g) => g.state === "open");
  if (open === undefined) return null;
  return { kind: "waiting_on_branches", groupId: open.id, openBranches: open.total - open.settled };
}

/** FR-10 banner text (W10.5). Replying stays allowed. */
export function formatComposerBanner(banner: ComposerBanner): string {
  const branches = banner.openBranches === 1 ? "branch" : "branches";
  return `Waiting on ${banner.openBranches} open ${branches} — you can still reply here anytime, or work through the branches first.`;
}
