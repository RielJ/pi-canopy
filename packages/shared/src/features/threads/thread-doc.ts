import { z } from "zod";
import { AttachedRefListSchema } from "./brief-attachments";
import { ModelTierSchema } from "./model-tier";
import { AreaReviewSchema, GateRecordSchema, LandingRecordSchema } from "../gate/gate";
import { TaskClosedSchema } from "../tasks/task";
import { ExtensionIdSchema, SkillNameSchema } from "./picks";
import { RunSettingsOverridesSchema } from "./run-settings";
import { TagListSchema, TagSchema } from "./tags";
import { TreeBudgetSchema } from "../tree-metrics/tree-budget";

/** Thread metadata stored in the `canopy.threads` document family (spec §5.2). */
/** Merge of a feature branch into the project's base branch (loop factory FR-M3, §6.3). */
export const FeatureMergeStateSchema = z.enum(["none", "merged", "conflict"]);
export type FeatureMergeState = z.infer<typeof FeatureMergeStateSchema>;

/** The Clean up offer after a merge (FR-M4, §6.3): shown, cleaned up, or hidden by Keep. */
export const FeatureCleanupStateSchema = z.enum(["offered", "done", "kept"]);
export type FeatureCleanupState = z.infer<typeof FeatureCleanupStateSchema>;

/**
 * Skills picked for a thread (FR-I4, FR-S4, FR-S5): `picked` are inlined in `thread_skills` in
 * order; `runFirst` (a subset of `picked`) are prepended to the first user turn.
 */
export const ThreadSkillsSchema = z
  .object({
    picked: z.array(SkillNameSchema),
    runFirst: z.array(SkillNameSchema),
  })
  .refine((s) => s.runFirst.every((name) => s.picked.includes(name)), {
    message: "runFirst must be a subset of picked",
    path: ["runFirst"],
  });
export type ThreadSkills = z.infer<typeof ThreadSkillsSchema>;

/** Thread-structure §11.2: the failure reason a parent picks for each reopen. */
export const VERDICT_TAGS = ["tests", "acceptance", "scope", "build"] as const;
export const VerdictTagSchema = z.enum(VERDICT_TAGS);
export type VerdictTag = z.infer<typeof VerdictTagSchema>;

/** One parent reopen of a node with feedback (FR-R1). */
export const VerdictSchema = z.strictObject({
  tag: VerdictTagSchema,
  feedback: z.string().trim().min(1),
  at: z.number(),
  /** From the judging tool call: a replayed call adds nothing, and the feedback send dedupes. */
  requestId: z.string().min(1),
  /** The feedback reached the node as a message. Absent: not yet sent, or the verdict stopped it. */
  delivered: z.literal(true).optional(),
});
export type Verdict = z.infer<typeof VerdictSchema>;

/** FR-R1: a node is reopened at most this many times; the next failed judgment goes to the user. */
export const MAX_REOPENS = 2;

/**
 * FR-R1, FR-R2: why a node's reopens stop and the user decides. `reopen_cap`: the parent judged it
 * failed after `MAX_REOPENS` reopens. `looping`: two verdicts share a tag. Null: the parent may
 * reopen again.
 */
export function reopenStop(verdicts: readonly Verdict[] | undefined): ReopenStop | null {
  if (verdicts === undefined) return null;
  const tags = new Set(verdicts.map((verdict) => verdict.tag));
  if (tags.size < verdicts.length) return "looping";
  return verdicts.length > MAX_REOPENS ? "reopen_cap" : null;
}

export type ReopenStop = "looping" | "reopen_cap";

/** FR-G6: how many times the parent reopened the node; a verdict that stopped it did not reopen. */
export function reopenCount(verdicts: readonly Verdict[] | undefined): number {
  if (verdicts === undefined) return 0;
  return reopenStop(verdicts) === null ? verdicts.length : verdicts.length - 1;
}

/** How a closed tree ended (`POST /threads/:id/close-tree`): its work finished, or it was given up. */
export const CLOSE_OUTCOMES = ["done", "abandoned"] as const;
export const CloseOutcomeSchema = z.enum(CLOSE_OUTCOMES);
export type CloseOutcome = z.infer<typeof CloseOutcomeSchema>;

/** The most characters a Close reason keeps. */
export const MAX_CLOSE_REASON_LENGTH = 2000;

/**
 * What Close changed, so Reopen puts it back exactly. Close freezes a tree: it changes no
 * lifecycle, fork group or plan, so only these fields need restoring.
 */
export const TreeClosedPriorSchema = z.strictObject({
  /** The root HEAD's `archived` before Close. */
  rootArchived: z.boolean(),
  /** A feature's driver before Close; null for a plain root. `autoWake` null: it was absent. */
  driver: z
    .strictObject({
      id: z.string().min(1),
      archived: z.boolean(),
      autoWake: z.boolean().nullable(),
    })
    .nullable(),
  /** The tasks the driver or the root had taken, as they were. Empty when Close moved none. */
  tasks: z.array(
    z.strictObject({
      id: z.string().min(1),
      closed: TaskClosedSchema.nullable(),
      takenBy: z.string().min(1).nullable(),
    }),
  ),
  /** Threads of the tree (the driver's subtree included) that had `autoStart`. */
  autoStart: z.array(z.string().min(1)),
});
export type TreeClosedPrior = z.infer<typeof TreeClosedPriorSchema>;

/** A closed tree's record on its root HEAD (`POST /threads/:id/close-tree`). */
export const TreeClosedSchema = z.strictObject({
  outcome: CloseOutcomeSchema,
  reason: z.string().trim().min(1).max(MAX_CLOSE_REASON_LENGTH).nullable(),
  at: z.number(),
  /** The Close request's `requestId`: its replay returns this close, not a second one. */
  requestId: z.string().min(1),
  prior: TreeClosedPriorSchema,
});
export type TreeClosed = z.infer<typeof TreeClosedSchema>;

/** A merge the server could not do on its own, with the files that conflict. */
const TreeConflictSchema = z.strictObject({
  files: z.array(z.string().min(1)).max(200),
  at: z.number().int().nonnegative(),
});

/**
 * Tree workflow U4b. `baseConflict`: merging the base branch into the tree branch conflicts; tree
 * done handles it. `crossTree`: another live tree's branch conflicts with this one; a warning that
 * blocks nothing. Both are cleared when a later check finds the merge clean.
 */
export const TreeHealthSchema = z.strictObject({
  baseConflict: TreeConflictSchema.extend({ base: z.string().min(1) }).optional(),
  crossTree: z.array(TreeConflictSchema.extend({ otherRootId: z.string().min(1) })).optional(),
});
export type TreeHealth = z.infer<typeof TreeHealthSchema>;

export const ThreadDocSchema = z.object({
  kind: z.enum(["head", "fork", "side_quest"]),
  title: z.string(),
  /** Conversation id of the HEAD. */
  rootId: z.string(),
  parentId: z.string().nullable(),
  /** Fork group in the parent. */
  forkGroupId: z.string().nullable(),
  anchorEntryId: z.string().nullable(),
  /** Side quests and proposals. */
  brief: z.string().nullable(),
  mode: z.enum(["discuss", "build"]),
  lifecycle: z.enum(["draft", "active", "completed", "dropped"]),
  archived: z.boolean(),
  dependsOn: z.array(z.string()),
  /**
   * Threads whose summaries were pulled into this thread as `canopy.pulled_summary` entries
   * (W10.2), in pull order. Written in the commit that appends the entry, so a pull is idempotent
   * per source. Absent on rows from before W10.2.
   */
  pulledFrom: z.array(z.string()).optional(),
  summary: z.string().nullable(),
  /** The `requestId` of the latest Reopen (W10.5), so its replay does not reopen the branch again. */
  reopenRequestId: z.string().min(1).optional(),
  dropReason: z.string().nullable(),
  createdAt: z.number(),
  /** Heads only. */
  repo: z
    .object({
      path: z.string(),
      baseBranch: z.string(),
      baseSha: z.string(),
    })
    .optional(),
  /** W13.1: set on the one Improve root (heads only). */
  system: z.literal("improve").optional(),
  /**
   * Tree-roles FR-DE2: where a Discuss node's edits go, set by its first `write`, `edit` or `bash`.
   * `branch` equals `target` for a feature HEAD, which edits the feature branch in place (FR-R6).
   */
  discussEdit: z
    .object({
      worktree: z.string(),
      branch: z.string(),
      /** The branch the edits land into (FR-DE4). */
      target: z.string(),
      /** The commit the edit branch started from; the size note (FR-DE8) diffs against it. */
      forkSha: z.string(),
      /** FR-DE6: the one automatic turn after failed quick checks was used. */
      retried: z.boolean().optional(),
      /** FR-DE6: why the last landing stopped and the node needs you. */
      blocked: z.string().optional(),
      /** Tree-roles O2: the target branch is checked out by a running node; lands when it idles. */
      waiting: z.boolean().optional(),
    })
    .optional(),
  build: z
    .object({
      branch: z.string(),
      worktree: z.string(),
      startSha: z.string(),
      headSha: z.string().optional(),
      commits: z.array(z.string()).optional(),
      /** The input `requestId` of the latest build launch (W10.3 auto-complete). */
      requestId: z.string().optional(),
      /** The launch `requestId` auto-complete already started a completion turn for. */
      autoCompletedFor: z.string().optional(),
      /** Tree workflow K2: the launch `requestId` whose run called `finish` and stored its note. */
      finishedFor: z.string().optional(),
      /** Tree workflow K2: the launch `requestId` that got its one nudge after a silent stop. */
      nudgedFor: z.string().optional(),
      /** The latest launch was off-queue (W10.3): its run holds no build slot, also after a restart. */
      offQueue: z.boolean().optional(),
    })
    .optional(),
  deletedAt: z.number().optional(),
  /**
   * Run settings overrides (W10.3). On a HEAD they are the root level: they apply to the HEAD and
   * are the defaults of every thread in its root. Absent on rows from before W10.3.
   */
  settings: RunSettingsOverridesSchema.optional(),
  /**
   * User-set tags (FR-11a). Forks and side quests copy the parent's tags at creation. Absent on
   * rows from before W11: read absent as `[]`.
   */
  tags: TagListSchema.optional(),
  /** Agent suggestions (`suggest_tags`), never one already in `tags`. Absent reads as `[]`. */
  suggestedTags: z.array(TagSchema).optional(),
  /** Suggestions the user dismissed; the agent cannot suggest them again. Absent reads as `[]`. */
  dismissedTags: z.array(TagSchema).optional(),
  /**
   * Start by itself when the status becomes Ready (FR-12a): set by plan Launch, cleared when the
   * auto-start fires, on archive, and when the first message is edited. Absent reads as `false`.
   */
  autoStart: z.boolean().optional(),
  /** The plan whose Launch created this thread (W12). */
  planId: z.string().min(1).optional(),
  /**
   * NC6: the files `propose_threads` `attach` stored for this thread (path, range, purpose, blob
   * sha), copied from its plan branch at Launch. The brief names them in prose for the agent; this
   * is the data a blob sweep reads (`attachedBlobShas`). Absent on older rows: read as `[]`.
   */
  attached: AttachedRefListSchema.optional(),
  // ---- loop factory (LF) ----
  /**
   * Heads: the project the root belongs to (FR-P3). Absent on rows from before LF; the server's
   * migration assigns them to the project of their `repo.path`. Read absent as "not yet migrated".
   */
  projectId: z.string().min(1).optional(),
  /** Feature-root heads: the driver thread whose first Launch created the root (FR-I6). */
  featureOf: z.string().min(1).optional(),
  /** Feature-root heads: `canopy/feat-<slug>`, the base of every build node (FR-I6, FR-M1). */
  featureBranch: z.string().min(1).optional(),
  /**
   * Feature-root heads: the branch Merge into base targets, the one `featureBranch` was cut from.
   * Not `repo.baseBranch`: on a feature root that is `featureBranch`, so nodes fork from it.
   * Absent on roots from before it; the server reads the base of the driver's Improve root.
   */
  featureBase: z.string().min(1).optional(),
  /** Feature-root heads: what tree upkeep (tree workflow U4b) found after a landing. */
  treeHealth: TreeHealthSchema.optional(),
  /**
   * The HEAD leads the tree (thread-structure FR-C1): set by an Improve launch and by promotion
   * (tree-roles FR-R2). Absent on a plain root. An older feature root with `featureOf` and
   * `featureBranch` but no `lead` reads as HEAD-led (`isHeadLed`, tree-roles FR-R7).
   */
  lead: z.literal("head").optional(),
  /**
   * Escalation notes (thread-structure FR-E2): topics whose questions go to the user, not the
   * parent. Absent: `[]`.
   */
  askUser: z.array(z.string().trim().min(1)).optional(),
  /**
   * Parent reopens with feedback (thread-structure FR-R1, FR-R2): one verdict per reopen, oldest
   * first. Absent: none. The third verdict, or a repeated tag, leaves the node Needs-you.
   */
  verdicts: z.array(VerdictSchema).optional(),
  /** Tree workflow K4: the latest code gate on `finish()`. Absent: no gate ran. */
  gate: GateRecordSchema.optional(),
  /** Tree workflow U4a: how the latest `finish()` landed on the parent branch. Absent: no landing. */
  landing: LandingRecordSchema.optional(),
  /**
   * Tree workflow C3: when the node's last journal digest was sent. The next digest lists entries
   * from this time on. Absent: since the node was created.
   */
  digestAt: z.number().optional(),
  /** Tree workflow K1a: the journal id of the note `finish` stored. Absent: no note. */
  noteId: z.string().min(1).optional(),
  /**
   * Tree workflow K6: who wrote this sub-head's roll-up. `server`: every child passed and the
   * server wrote it from their notes, with no sub-head turn. Absent: not rolled up.
   */
  rolledUp: z.enum(["agent", "server"]).optional(),
  /** Tree workflow K8: this sub-head's latest area review. Absent: none ran. */
  areaReview: AreaReviewSchema.optional(),
  /**
   * Thread-structure FR-R3: a Done waiter whose blockers were reopened. It is reopened to merge
   * their fix once every one is Done again. Absent: nothing to merge.
   */
  rebaseOn: z.array(z.string()).optional(),
  /** FR-R3: the merge-the-fix message a reopened waiter gets next; cleared once it is sent. */
  rebaseMessage: z
    .strictObject({ requestId: z.string().min(1), text: z.string().min(1) })
    .optional(),
  /**
   * FR-R4: the dropped waiter this fresh branch replaced, because merging its blocker's fix would
   * have conflicted. A Next notice says so until the branch is Done.
   */
  replaces: z.string().min(1).optional(),
  /** FR-R4: the fresh branch that replaced this dropped waiter; its row links there. */
  replacedBy: z.string().min(1).optional(),
  /**
   * Paths a parent or HEAD added to this node's `owns` after Launch (`update_node` `owns`), so a
   * fix that spills past the planned paths stays on this node instead of a new one. Read with the
   * plan branch's `owns` through `ownsWithGranted`. A path another live node owns is shared: a
   * write by either warns the other. Absent reads as `[]`.
   */
  ownsGranted: z.array(z.string().min(1)).optional(),
  /**
   * Feature-root heads: the handoff doc's goal and acceptance bar (FR-H3), shown to the feature's
   * Discuss nodes. The whole doc is the HEAD's first entry.
   */
  handoff: z.strictObject({ goal: z.string().min(1), acceptanceBar: z.string().min(1) }).optional(),
  /** Feature-root heads: merge into base (FR-M3). Absent reads as `none`. */
  mergeState: FeatureMergeStateSchema.optional(),
  /** Feature-root heads, `mergeState: conflict` only: the conflicting repo-relative files. */
  mergeConflictFiles: z.array(z.string()).optional(),
  /** Feature-root heads: the Clean up offer (FR-M4). Absent: not offered yet (no merge). */
  cleanup: FeatureCleanupStateSchema.optional(),
  /**
   * Feature-root heads, after a squash Merge (tree workflow U8): the squash commit on base, and each
   * tree branch's sha recorded before it. Clean up deletes only branches still at their sha.
   * Written just before base moves to the commit, so it can name a commit base never got: read it
   * only together with a check that base contains `commit`.
   */
  squash: z
    .strictObject({
      commit: z.string().min(1),
      branches: z.record(z.string(), z.string().min(1)),
    })
    .optional(),
  /**
   * HEAD-led feature roots (thread-structure FR-L4): the HEAD marked the feature done with this
   * summary. Merge into base waits for the user's click; a user message to the HEAD clears it and
   * starts another round.
   */
  featureDone: z.strictObject({ summary: z.string().min(1), at: z.number() }).optional(),
  /**
   * Multi-tree Grow FR-W3, feature roots: the root ids of the same driver's trees that must merge
   * before anything in this tree starts. Cleared on release. Absent or empty: not waiting.
   */
  waitsOn: z.array(z.string().min(1)).optional(),
  /** Multi-tree Grow FR-W5: when the trees in `waitsOn` had all merged and this tree started. */
  released: z.strictObject({ at: z.number() }).optional(),
  /**
   * Root HEADs only: the tree is closed (`POST /threads/:id/close-tree`). Nothing in it, nor in a
   * feature's driver, runs, starts, wakes or takes a message until Reopen clears it. Absent: open.
   */
  closed: TreeClosedSchema.optional(),
  /** Tree workflow K10, feature roots: the tree's spend and its launch estimate. Absent: not tracked. */
  budget: TreeBudgetSchema.optional(),
  /** Tree workflow K9: the plan node's model size, stamped at launch. Absent: the role's. */
  modelTier: ModelTierSchema.optional(),
  /**
   * Tree workflow U6, feature Build nodes: the node's place in a strict linear chain of Build
   * nodes. The chain shares the first node's worktree and branch; node `index` starts only after
   * the node before it is Done. Stamped at launch. Absent: not in a chain.
   */
  chain: z
    .strictObject({
      /** The chain's first node, whose worktree and branch the chain uses. */
      firstId: z.string().min(1),
      /** 0 for the first node. */
      index: z.number().int().min(0),
      length: z.number().int().min(2),
    })
    .optional(),
  /**
   * Tree workflow U5, area sub-heads and feature roots: the latest regression check of the scope.
   * `key` names the landings it covered, so a restart does not rerun it and a new landing does.
   */
  regressionCheck: z
    .strictObject({
      key: z.string().min(1),
      result: z.enum(["pass", "fail", "none"]),
      at: z.number(),
    })
    .optional(),
  /** Drivers: the feature root created by their first Launch (FR-I6). Absent before it. */
  featureRootId: z.string().min(1).optional(),
  /** Drivers: Launches since your last message (FR-I7, FR-I10). Absent reads as `0`. */
  waves: z.int().min(0).optional(),
  /**
   * Drivers: auto-wake on feature-root node events (FR-I8). Set false when `waves` reaches
   * `driverWaveCap` (FR-I10), true again on your next message. Absent reads as `true`.
   */
  autoWake: z.boolean().optional(),
  /** Every thread: skills picked at creation (FR-I4). Absent reads as `{ picked: [], runFirst: [] }`. */
  skills: ThreadSkillsSchema.optional(),
  /**
   * Every thread: the extension set fixed at creation (FR-E8), the project's enabled set plus
   * picks. Absent reads as `[]` (rows from before LF run without extensions).
   */
  extensions: z.array(ExtensionIdSchema).optional(),
  /**
   * Discuss threads: real folders outside the repo the user allowed the read tools and `run` to
   * read (`POST /threads/:id/outside-reads`). One row per folder. Forks do not inherit them. Absent
   * reads as `[]`.
   */
  outsideReadGrants: z
    .array(z.object({ dir: z.string().min(1), grantedAt: z.number() }))
    .optional(),
});

export type ThreadDoc = z.infer<typeof ThreadDocSchema>;
