import { z } from "zod";
import { ThreadModeSchema } from "./thread-fields";

/**
 * Transcript entry kinds pi-canopy writes into a thread itself, beside Durable's `pi.*` kinds. The
 * server writes them; the web renders them. Durable relays `kind` and `data` unchanged.
 */

/** A system notice in a thread's transcript (M4.2): no model message, `data` per cause. */
export const CANOPY_NOTICE_KIND = "canopy.notice";

/**
 * Every cause carries `text`, a full sentence for the reader.
 * - `merge_conflict`: a build could not start because merging a dependency's branch into the
 *   thread's branch conflicted in `files` (FR-24, §12.4).
 * - `skill_missing`: skills the thread picked are gone from disk; it runs without them (loop
 *   factory FR-S7).
 * - `extension_failed`: extension `extensionId` failed for this thread (loop factory FR-E10).
 */
export const CanopyNoticeDataSchema = z.discriminatedUnion("cause", [
  z.object({
    cause: z.literal("merge_conflict"),
    text: z.string(),
    dependency: z.string(),
    branch: z.string(),
    files: z.array(z.string()),
  }),
  z.object({
    cause: z.literal("skill_missing"),
    text: z.string(),
    skills: z.array(z.string()).min(1),
  }),
  z.object({
    cause: z.literal("extension_failed"),
    text: z.string(),
    extensionId: z.string().min(1),
  }),
  /** Thread-structure FR-R1, FR-R2: the parent stopped reopening; every verdict, oldest first. */
  z.object({
    cause: z.literal("reopen_stopped"),
    text: z.string(),
    verdicts: z.array(z.object({ tag: z.string(), feedback: z.string() })).min(1),
  }),
  /** Tree workflow K8: a Build node finished with `acceptManual` bars only you can judge. */
  z.object({
    cause: z.literal("sign_off"),
    text: z.string(),
    bars: z.array(z.string()).min(1),
  }),
  /**
   * Tree workflow K10, before 2026-12-03: the tree's spend reached its cap and paused it. Nothing
   * appends this anymore (spend is only tracked); kept so older transcripts still parse.
   */
  z.object({
    cause: z.literal("budget_reached"),
    text: z.string(),
    budgetUsd: z.number(),
    spentUsd: z.number(),
  }) /** Tree-roles FR-DE5, FR-DE6: a Discuss node's edits landed, wait to land, or are stopped. */,
  z.object({
    cause: z.literal("edit_landing"),
    text: z.string(),
  }),
]);
export type CanopyNoticeData = z.infer<typeof CanopyNoticeDataSchema>;

/**
 * The parent's synthesis input when its fork group settles (W6.4). Durable places it as this kind
 * instead of `pi.user`; the model still sees the text as a user message. Before this marker the
 * entry was a plain `pi.user` whose text starts with `[Fork settled]`.
 */
export const SYNTHESIS_ENTRY_KIND = "canopy.synthesis";

export const SynthesisEntryDataSchema = z.object({ groupId: z.string() });
export type SynthesisEntryData = z.infer<typeof SynthesisEntryDataSchema>;

/**
 * A Done thread's summary pulled into this thread as context (W10.2, W10.5), without a reply. The
 * next run sees it. At most one per source thread: pulling the same source again is a no-op.
 */
export const PULLED_SUMMARY_ENTRY_KIND = "canopy.pulled_summary";

export const PulledSummaryEntryDataSchema = z.object({
  fromThreadId: z.string().min(1),
  /** The source thread's title when it was pulled. */
  title: z.string(),
  summary: z.string(),
});
export type PulledSummaryEntryData = z.infer<typeof PulledSummaryEntryDataSchema>;

/**
 * A sub-head's roll-up reaching its parent (thread-structure FR-L2): the model reads the text as a
 * user message and runs a turn. Same data as a pulled summary. When the roll-up settles the
 * parent's group, the synthesis carries the summary instead and no roll-up entry is written.
 */
export const ROLL_UP_ENTRY_KIND = "canopy.roll_up";

/**
 * Thread-structure FR-L6: every node below a HEAD-led root has finished, placed on the HEAD as a
 * user message that runs a turn. Same data as a pulled summary: `fromThreadId` and `title` name
 * the node that finished last, and `summary` holds the text the HEAD reads. When that node is the
 * HEAD's own child, its synthesis carries the text instead and no tree-done entry is written.
 */
export const TREE_DONE_ENTRY_KIND = "canopy.tree_done";

/**
 * A node's question for another node (tree workflow C5a `ask`), placed on the recipient as a user
 * message: it steers a running node and runs one turn of an idle one. Same data as a pulled
 * summary; `summary` holds the question.
 */
export const CHILD_QUESTION_ENTRY_KIND = "canopy.child_question";

export const ChildQuestionEntryDataSchema = PulledSummaryEntryDataSchema.extend({
  /** The ask it belongs to, so a later `canopy.question_answered` pairs with it. */
  askId: z.string().min(1).optional(),
});
export type ChildQuestionEntryData = z.infer<typeof ChildQuestionEntryDataSchema>;

/**
 * Tree workflow C5b: a question the node answered without a turn in its own conversation. Either a
 * Done node answered in a reply-only fork, which has no transcript of its own, or the answer came
 * from the node's records without waking it (`source` is the quoted journal entry). The server
 * writes the question (`canopy.child_question`, display only) and then this answer into the node's
 * conversation, so its chat shows both. Display only, no model message.
 */
export const QUESTION_ANSWERED_ENTRY_KIND = "canopy.question_answered";

export const QuestionAnsweredEntryDataSchema = z.object({
  askId: z.string().min(1),
  answer: z.string(),
  /** Set when the answer was quoted from the node's records: the journal entry it quotes. */
  source: z.string().min(1).optional(),
});
export type QuestionAnsweredEntryData = z.infer<typeof QuestionAnsweredEntryDataSchema>;

/**
 * Before C5a: a parent's `answer_child` reply, placed on the waiting node as its next user message.
 * Kept so older transcripts still render. Same data as a pulled summary.
 */
export const PARENT_ANSWER_ENTRY_KIND = "canopy.parent_answer";

/**
 * Tree workflow C5a: another node's `send` (or a late answer), placed in the recipient's
 * conversation as a user message. Same data as a pulled summary; `summary` holds the message and
 * `fromThreadId` the sender. Three ways in: steered into a running node, as input that wakes an idle
 * node, or as a `passive` write that waits for the node's next turn and starts none.
 */
export const NODE_MESSAGE_ENTRY_KIND = "canopy.node_message";

export const NodeMessageEntryDataSchema = PulledSummaryEntryDataSchema.extend({
  /**
   * Written without starting a turn. Unlike user input it keeps the node's Needs you: a message
   * the node has not acted on answers nothing the user was asked.
   */
  passive: z.literal(true).optional(),
});
export type NodeMessageEntryData = z.infer<typeof NodeMessageEntryDataSchema>;

/**
 * A thread's mode changed (FR-4, W10.3 Phase): display only, no model message. The server writes
 * one per actual change; setting the same mode writes nothing.
 */
export const MODE_CHANGE_ENTRY_KIND = "canopy.mode_change";

export const ModeChangeEntryDataSchema = z.object({ from: ThreadModeSchema, to: ThreadModeSchema });
export type ModeChangeEntryData = z.infer<typeof ModeChangeEntryDataSchema>;

/**
 * Multi-tree Grow FR-M1, FR-M2: one of a driver's trees reached a milestone. The server writes it
 * into the driver's conversation as a `write` submission, so it never starts a turn. `model` holds
 * `text` for the driver's next turn; the web renders `data` as one line that links to the tree.
 */
export const TREE_MILESTONE_ENTRY_KIND = "canopy.tree_milestone";

/**
 * - `launched`: the tree started at launch. `waiting`: it launched but waits for `blockers`.
 * - `released`: every tree it waited for merged, and its nodes start now.
 * - `done`: its HEAD marked the feature done; Merge into base waits for the user.
 * - `merged`: its branch merged into base. `closed`: the user closed it.
 * - `blocked`: a tree it waits for was closed, so it cannot start (FR-W6).
 * - `release_failed`: its branch has commits of its own, so the server did not reset it (FR-W5).
 */
export const TreeMilestoneEventSchema = z.enum([
  "launched",
  "waiting",
  "released",
  "done",
  "merged",
  "closed",
  "blocked",
  "release_failed",
]);
export type TreeMilestoneEvent = z.infer<typeof TreeMilestoneEventSchema>;

export const TreeMilestoneEntryDataSchema = z.object({
  rootId: z.string().min(1),
  title: z.string(),
  event: TreeMilestoneEventSchema,
  /** The full sentence the driver reads, also shown in the web. */
  text: z.string().min(1),
  /** `waiting` and `blocked`: the trees in question. */
  blockers: z.array(z.object({ rootId: z.string().min(1), title: z.string() })).optional(),
});
export type TreeMilestoneEntryData = z.infer<typeof TreeMilestoneEntryDataSchema>;
