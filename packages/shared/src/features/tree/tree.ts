import { z } from "zod";
import { BackgroundRunBadgeSchema } from "../background-runs/background-runs";
import { FeatureViewSchema } from "../grow/grow";
import { TreeHarnessSchema } from "../harness";
import { ThreadIdSchema, TreeIdSchema, TsSchema } from "../keys";
import { ReviewStateSchema } from "../review/review";
import { GateViewSchema } from "../threads/gate";
import { RepoSchema } from "../threads/thread-fields";

import {
  ChainViewSchema,
  ClosedTreeViewSchema,
  ThreadSummarySchema,
} from "../threads/thread-summary";

/** One tree (root) in the switcher, the toolbar and the graph. */
export const TreeSummarySchema = z.object({
  id: TreeIdSchema,
  title: z.string(),
  projectId: z.string().min(1).optional(),
  /** Harness, archived, and what the harness can do. */
  tree: TreeHarnessSchema,
  repo: RepoSchema,
  baseShortSha: z.string().min(1).optional(),
  createdAt: TsSchema,
  lastActivityAt: TsSchema,
  threadCount: z.number().int().min(0),
  feature: FeatureViewSchema.optional(),
  closed: ClosedTreeViewSchema.optional(),
});
export type TreeSummary = z.infer<typeof TreeSummarySchema>;

/** Why a root HEAD that waits for other trees has not started. */
export const WaitsForViewSchema = z.object({
  /** `waiting` names the unmerged blockers, `blocked` the ones closed without merging. */
  status: z.enum(["waiting", "blocked"]),
  trees: z.array(z.object({ rootId: TreeIdSchema, title: z.string() })).min(1),
});
export type WaitsForView = z.infer<typeof WaitsForViewSchema>;

/** A tool call waiting for the user's approval, as a graph badge. */
export const NodeApprovalSchema = z.object({
  id: z.string().min(1),
  tool: z.string().min(1),
  reason: z.string(),
});
export type NodeApproval = z.infer<typeof NodeApprovalSchema>;

/** The ask between nodes a node is parked on, as a graph badge. */
export const NodeAskSchema = z.object({
  askId: z.string().min(1),
  question: z.string(),
  toTitle: z.string(),
});
export type NodeAsk = z.infer<typeof NodeAskSchema>;

/** A graph card. */
export const TreeNodeSchema = ThreadSummarySchema.extend({
  /** HEAD for heads, DRAFT with no user or assistant messages, else THREAD. */
  label: z.enum(["HEAD", "DRAFT", "THREAD"]),
  forkGroupId: z.string().min(1).nullable(),
  /** The first non-blank line of the brief. */
  goal: z.string().min(1).optional(),
  /** How many times its parent reopened it. Absent at zero. */
  reopens: z.number().int().positive().optional(),
  /** Archived itself or under an archived ancestor. */
  archivedInTree: z.boolean(),
  closed: ClosedTreeViewSchema.optional(),
  /** Short model name for the card footer; null when none is configured yet. */
  modelShortName: z.string().nullable(),
  /** Shown only when > 0 and the thread is not Done. */
  unblocks: z.number().int().min(0),
  waitingOn: z.array(ThreadIdSchema).min(1).optional(),
  /**
   * The nodes that it needs something from which never comes: it does not start until its lead
   * changes that. Absent when none.
   */
  pausedBy: z.array(ThreadIdSchema).min(1).optional(),
  /** The nodes it is in a loop with: they wait for each other for ever. Absent when none. */
  stuckWith: z.array(ThreadIdSchema).min(1).optional(),
  waitsFor: WaitsForViewSchema.optional(),
  chain: ChainViewSchema.optional(),
  taskId: z.string().min(1).optional(),
  approvals: z.array(NodeApprovalSchema).min(1).optional(),
  ask: NodeAskSchema.optional(),
  gate: GateViewSchema.optional(),
  backgroundRuns: z.array(BackgroundRunBadgeSchema).min(1).optional(),
  /**
   * A feature root's review gate (pi-kit RS-5): the HEAD card band shows `Ready for review` or
   * `Approved`. Absent on other nodes and on trees that cannot graft.
   */
  reviewState: ReviewStateSchema.optional(),
  /** Open asks for the user in a HEAD's or sub-head's subtree (pi-kit NY-1). Absent at zero. */
  needsYou: z.number().int().positive().optional(),
});
export type TreeNode = z.infer<typeof TreeNodeSchema>;

/**
 * `parent` (parent to child), `dependency` (from what a node waits for), or `builds_on` (from what
 * it continues without waiting).
 */
export const TreeEdgeSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["parent", "dependency", "builds_on"]),
  source: ThreadIdSchema,
  target: ThreadIdSchema,
  /** On a `dependency`: what the target needs from the source, when that was given. */
  need: z.string().min(1).optional(),
  /**
   * On a `dependency` that ends when the source hands one thing over, not when it is done. `lost`:
   * that never comes.
   */
  handOver: z.enum(["open", "over", "lost"]).optional(),
});
export type TreeEdge = z.infer<typeof TreeEdgeSchema>;
