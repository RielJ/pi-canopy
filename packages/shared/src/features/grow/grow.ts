import { z } from "zod";
import { TsSchema } from "../keys";
import { RequestIdSchema } from "../route";
import { ImageAttachmentSchema, MAX_IMAGES_PER_MESSAGE } from "../threads/image-attachment";
import { NewThreadSettingsSchema } from "../threads/thread-requests";
import { TaskIdSchema } from "../tasks/task";

/**
 * Grow / improve and the feature root (P1, deferred). A driver thread launches a feature: a tree
 * whose nodes land on one feature branch, merged into the project's base when they are done.
 */

/** A feature's nodes (the HEAD excluded) by derived status. */
export const DriverProgressSchema = z.object({
  /** Live nodes whose status is `done`. */
  done: z.int().min(0),
  /** Live nodes that were not dropped. */
  total: z.int().min(0),
  /** Live nodes whose status is `needs_you`. */
  needsYou: z.int().min(0),
  /** Live nodes that were dropped, absent when none. They count toward neither `total` nor `done`. */
  dropped: z.int().min(1).optional(),
});
export type DriverProgress = z.infer<typeof DriverProgressSchema>;

/** Merge of a feature branch into the project's base branch. */
export const FeatureMergeStateSchema = z.enum(["none", "merged", "conflict"]);
export type FeatureMergeState = z.infer<typeof FeatureMergeStateSchema>;

/** The Clean up offer after a merge: shown, cleaned up, or hidden by Keep. */
export const FeatureCleanupStateSchema = z.enum(["offered", "done", "kept"]);
export type FeatureCleanupState = z.infer<typeof FeatureCleanupStateSchema>;

/** A merge the server could not do on its own, with the files that conflict. */
const TreeConflictSchema = z.object({
  files: z.array(z.string().min(1)),
  at: TsSchema,
});

/**
 * Tree upkeep: the base branch conflicts with the tree branch (`baseConflict`), or another live
 * tree's branch does (`crossTree`, a warning). Cleared when a later check finds the merge clean.
 */
export const TreeHealthViewSchema = z.object({
  baseConflict: TreeConflictSchema.extend({ base: z.string().min(1) }).optional(),
  crossTree: z.array(TreeConflictSchema.extend({ otherRootId: z.string().min(1) })).optional(),
});
export type TreeHealthView = z.infer<typeof TreeHealthViewSchema>;

/** The tree's launch estimate and spend so far (K10). Tracked only: nothing pauses. */
export const TreeBudgetViewSchema = z.object({
  estimateUsd: z.number().nonnegative().optional(),
  spentUsd: z.number().nonnegative(),
});
export type TreeBudgetView = z.infer<typeof TreeBudgetViewSchema>;

/** A feature root's feature. */
export const FeatureViewSchema = z.object({
  /** Absent: no merge conflict is known. */
  health: TreeHealthViewSchema.optional(),
  /** Absent: the tree has no estimate or spend yet. */
  budget: TreeBudgetViewSchema.optional(),
  /** The driver thread whose first launch created the root. Absent on a promoted root. */
  of: z.string().min(1).optional(),
  /** The feature branch. */
  branch: z.string().min(1),
  /** The branch Merge into base targets, e.g. `main`. Absent: none other than `branch` is known. */
  base: z.string().min(1).optional(),
  mergeState: FeatureMergeStateSchema,
  /** `mergeState: conflict` only: the conflicting repo-relative files. */
  conflictFiles: z.array(z.string()).optional(),
  /** The Clean up offer. Absent: not offered yet. */
  cleanup: FeatureCleanupStateSchema.optional(),
  /** The HEAD leads the feature. Absent: driver-led. */
  lead: z.literal("head").optional(),
  /** HEAD-led only: the HEAD marked the feature done with this summary; Merge into base waits. */
  doneSummary: z.string().min(1).optional(),
  /** Merge into base waits until every node is completed and none needs you. */
  progress: DriverProgressSchema,
});
export type FeatureView = z.infer<typeof FeatureViewSchema>;

/**
 * A HEAD-led feature's state. `waiting`: the trees it waits on have not all merged. `blocked`: one
 * of them was closed.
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

/** One tree a driver launched. */
export const DriverTreeSchema = z.object({
  rootId: z.string().min(1),
  title: z.string(),
  status: FeatureStatusSchema,
  progress: DriverProgressSchema,
  /** The trees this one waits for, until it is released. Empty: it does not wait. */
  waitsOn: z.array(z.object({ rootId: z.string().min(1), title: z.string() })),
});
export type DriverTree = z.infer<typeof DriverTreeSchema>;

/** A driver's state. */
export const DriverStateSchema = z.object({
  /** The feature root its first launch created. Absent before it. */
  featureRootId: z.string().min(1).optional(),
  /** Wakes on feature-root node events. Absent: this server does not wake drivers. */
  autoWake: z.boolean().optional(),
  /** Present once the feature root exists. */
  progress: DriverProgressSchema.optional(),
  featureStatus: FeatureStatusSchema.optional(),
  /** Every live tree the driver launched, oldest first. Absent before the first launch. */
  trees: z.array(DriverTreeSchema).optional(),
});
export type DriverState = z.infer<typeof DriverStateSchema>;

/** A driver's Feature complete card, waiting for confirmation. */
export const PendingCompletionViewSchema = z.object({ summary: z.string().min(1) });
export type PendingCompletionView = z.infer<typeof PendingCompletionViewSchema>;

/** Grow / improve: the driver, its feature, and the Feature complete card. */
export const GrowViewSchema = z.object({
  driver: DriverStateSchema,
  feature: FeatureViewSchema.optional(),
  /** The newest completion proposal waits for confirmation. */
  pendingCompletion: PendingCompletionViewSchema.optional(),
});
export type GrowView = z.infer<typeof GrowViewSchema>;

/**
 * `POST /projects/:id/improve`: creates the project's Improve root on first use, then a Discuss
 * driver thread from `text` and `images`.
 */
export const StartProjectImproveRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    text: z.string().trim().default(""),
    images: z.array(ImageAttachmentSchema).max(MAX_IMAGES_PER_MESSAGE).optional(),
    /** The driver's run settings, set before its first message runs. */
    settings: NewThreadSettingsSchema.optional(),
    /**
     * The driver takes this feature task. Absent: the server files a `feature` task from `text`
     * and the driver takes it.
     */
    taskId: TaskIdSchema.optional(),
  })
  .refine((b) => b.text.length > 0, { message: "Describe the change", path: ["text"] });
export type StartProjectImproveRequest = z.infer<typeof StartProjectImproveRequestSchema>;

/** `POST /roots/:id/merge-feature` result. `conflict`: the merge was aborted; `files` conflict. */
export const MergeFeatureResultSchema = z.discriminatedUnion("result", [
  z.object({ result: z.literal("merged"), sha: z.string().min(1) }),
  z.object({ result: z.literal("already_merged") }),
  z.object({ result: z.literal("conflict"), files: z.array(z.string()).min(1) }),
]);
export type MergeFeatureResult = z.infer<typeof MergeFeatureResultSchema>;

/** `POST /roots/:id/cleanup`. `keep: true` is Keep: it only hides the offer. */
export const CleanupFeatureRequestSchema = z.object({
  requestId: RequestIdSchema,
  keep: z.boolean().optional(),
});
export type CleanupFeatureRequest = z.infer<typeof CleanupFeatureRequestSchema>;

/**
 * Clean up or Keep. `kept`: only the offer was hidden; the lists are empty. `done`: removed
 * worktrees (absolute paths), deleted branches, and branches kept because they are not merged.
 */
export const CleanupFeatureResultSchema = z.object({
  cleanup: z.enum(["done", "kept"]),
  removedWorktrees: z.array(z.string()),
  deletedBranches: z.array(z.string()),
  unmergedBranches: z.array(z.string()),
});
export type CleanupFeatureResult = z.infer<typeof CleanupFeatureResultSchema>;
