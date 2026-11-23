import { z } from "zod";
import {
  ForkGroupStateSchema,
  RepoSchema,
  THREAD_STATUS_PRECEDENCE,
  ThreadKindSchema,
  ThreadLifecycleSchema,
  ThreadModeSchema,
  ThreadStatusSchema,
  formatThreadStatus,
} from "../threads";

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

export const ModelRefSchema = z.object({ provider: z.string(), id: z.string() });
export type ModelRef = z.infer<typeof ModelRefSchema>;

/** Mirrors pi-ai's `ModelThinkingLevel` without importing pi-ai into shared. */
export const ThinkingLevelSchema = z.enum([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);
export type ThinkingLevel = z.infer<typeof ThinkingLevelSchema>;

/** §12.3 Needs-you mode, resolved global → root → thread. */
export const NeedsYouModeSchema = z.enum(["ask_user", "text"]);
export type NeedsYouMode = z.infer<typeof NeedsYouModeSchema>;

/**
 * How a build run gets its slot (W10.3, W7.2). `queued` waits for a build slot; `off_queue` starts
 * at once and does not count against the cap. Every build has its own worktree either way.
 */
export const BuildExecutionSchema = z.enum(["queued", "off_queue"]);
export type BuildExecution = z.infer<typeof BuildExecutionSchema>;

/** The effective run settings of a thread (W10.3), resolved thread → root → global. */
export const RunSettingsViewSchema = z.object({
  /** Null while no model is configured. */
  model: ModelRefSchema.nullable(),
  /** Null: none set, so the model's default applies. */
  thinkingLevel: ThinkingLevelSchema.nullable(),
  needsYouMode: NeedsYouModeSchema,
  buildExecution: BuildExecutionSchema,
  /** Branches only: start the completion turn when a build run ends without a failure. */
  autoComplete: z.boolean(),
  /** Added to the agent's system context. Null when none. */
  extraInstructions: z.string().nullable(),
});
export type RunSettingsView = z.infer<typeof RunSettingsViewSchema>;

/** The run settings a thread has with no overrides anywhere. A new object on every call. */
export function defaultRunSettingsView(): RunSettingsView {
  return {
    model: null,
    thinkingLevel: null,
    needsYouMode: "ask_user",
    buildExecution: "queued",
    autoComplete: false,
    extraInstructions: null,
  };
}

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

/** One root in `GET /roots` (W1, FR-1), with summary counts. */
export const RootSummarySchema = z.object({
  id: z.string(),
  title: z.string(),
  repo: RepoSchema,
  /** `repo.baseSha` abbreviated for the root's header subline, `about <sha>` (W10.6). */
  baseShortSha: z.string().min(1),
  createdAt: z.number(),
  /** Newest entry time across the root's threads (epoch ms). */
  lastActivityAt: z.number(),
  /** Live (not deleted) threads in the root, the HEAD included. */
  threadCount: z.int().min(0),
  statusCounts: StatusCountsSchema,
});
export type RootSummary = z.infer<typeof RootSummarySchema>;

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
  /** Threads this one waits on (FR-11): any live thread in the same root. */
  dependsOn: z.array(z.string()),
  /** Threads whose summaries this thread pulled as `canopy.pulled_summary` entries (W10.2). */
  pulledFrom: z.array(z.string()),
  /** The effective run settings (W10.3): thread override, else root, else global default. */
  settings: RunSettingsViewSchema,
  /** Newest entry time (epoch ms). */
  lastActivityAt: z.number(),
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
  mode: ThreadModeSchema,
  lifecycle: ThreadLifecycleSchema,
  archived: z.boolean(),
  status: ThreadStatusSchema,
  /** Short model name for the card footer; null when none is configured yet. */
  modelShortName: z.string().nullable(),
  /** FR-13. Shown only when > 0 and the thread is not Done. */
  unblocks: z.int().min(0),
  lastActivityAt: z.number(),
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
