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
  system: z.literal("improve").optional(),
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
  /** The node's number in its tree: the HEAD is 1. Absent: the card shows `shortId`. */
  number: z.number().int().positive().optional(),
  waitingOn: z.array(ThreadIdSchema).min(1).optional(),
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

/** `parent` (solid, parent to child) or `dependency` (dashed, dependency to dependent). */
export const TreeEdgeSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["parent", "dependency"]),
  source: ThreadIdSchema,
  target: ThreadIdSchema,
});
export type TreeEdge = z.infer<typeof TreeEdgeSchema>;
