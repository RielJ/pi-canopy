import { z } from "zod";
import { KeySchema, SeqSchema, ThreadIdSchema, TsSchema } from "../keys";
import { SentReviewCommentSchema } from "../review/review-comment";
import { UsageViewSchema } from "../usage";
import { AssistantPartSchema, UserPartSchema } from "./transcript-parts";

const RowBase = z.object({ key: KeySchema, seq: SeqSchema });

export const NOTICE_KINDS = [
  "compaction",
  "reset",
  "skill_missing",
  "extension_failed",
  "sign_off",
  "budget_reached",
  "edit_landing",
  "output_limit",
  "merge_conflict",
  "reopen_stopped",
  /** A message an extension shows in the transcript. */
  "custom",
  /** A `!command` the user ran, with its output. */
  "command",
] as const;
export const NoticeKindSchema = z.enum(NOTICE_KINDS);
export type NoticeKind = z.infer<typeof NoticeKindSchema>;

export const PULLED_VIAS = [
  "pull",
  "roll_up",
  "question",
  "answer",
  "message",
  "tree_done",
] as const;
export const PulledViaSchema = z.enum(PULLED_VIAS);
export type PulledVia = z.infer<typeof PulledViaSchema>;

/** How a reply ended. `outputLimit`: the model hit its output limit. */
export const ReplyEndSchema = z.enum(["done", "stopped", "error", "outputLimit"]);
export type ReplyEnd = z.infer<typeof ReplyEndSchema>;

export const UserRowSchema = RowBase.extend({
  kind: z.literal("user"),
  at: TsSchema,
  parts: z.array(UserPartSchema),
  forkable: z.boolean(),
});
export type UserRow = z.infer<typeof UserRowSchema>;

export const AssistantRowSchema = RowBase.extend({
  kind: z.literal("assistant"),
  at: TsSchema,
  /** Text, thinking and tool calls, in order. */
  parts: z.array(AssistantPartSchema),
  end: ReplyEndSchema,
  /** The model request's error text, when `end` is `error`. */
  error: z.string().optional(),
  /** The last reply of a turn; only it shows usage. */
  turnEnd: z.boolean(),
  /** Absent: not a turn end. `null`: the harness did not report usage (US-2). */
  usage: UsageViewSchema.nullable().optional(),
  /** Reply wall time, for the activity line. */
  durationMs: z.number().min(0).optional(),
  /** A fork may anchor here, and the `fork` capability is on. */
  forkable: z.boolean(),
});
export type AssistantRow = z.infer<typeof AssistantRowSchema>;

export const NoticeRowSchema = RowBase.extend({
  kind: z.literal("notice"),
  notice: NoticeKindSchema,
  text: z.string(),
  /** A message canopy sent to the node: what follows is a new turn, as after a user message. */
  startsTurn: z.boolean().optional(),
  files: z.array(z.string()).optional(),
  verdicts: z.array(z.object({ tag: z.string(), feedback: z.string() })).optional(),
});
export type NoticeRow = z.infer<typeof NoticeRowSchema>;

/** A hole between two loaded pages. */
export const GapRowSchema = RowBase.extend({
  kind: z.literal("gap"),
  before: KeySchema,
  after: KeySchema,
});
export type GapRow = z.infer<typeof GapRowSchema>;

/** "Load earlier" at the top. `before` is the key of the oldest loaded row. */
export const EarlierRowSchema = RowBase.extend({ kind: z.literal("earlier"), before: KeySchema });
export type EarlierRow = z.infer<typeof EarlierRowSchema>;

/** The reply being streamed. */
export const LiveRowSchema = RowBase.extend({
  kind: z.literal("live"),
  parts: z.array(AssistantPartSchema),
  retry: z.object({ attempt: z.number().int().min(1), error: z.string() }).optional(),
});
export type LiveRow = z.infer<typeof LiveRowSchema>;

export const QueuedRowSchema = RowBase.extend({
  kind: z.literal("queued"),
  mode: z.enum(["followUp", "steer"]),
  text: z.string(),
  imageCount: z.number().int().min(0),
});
export type QueuedRow = z.infer<typeof QueuedRowSchema>;

export const FailureRowSchema = RowBase.extend({
  kind: z.literal("failure"),
  text: z.string(),
  /** Retry applies: the `retry` capability is on and the failure can be retried. */
  retryable: z.boolean(),
});
export type FailureRow = z.infer<typeof FailureRowSchema>;

export const MilestoneRowSchema = RowBase.extend({
  kind: z.literal("milestone"),
  rootId: z.string().min(1),
  title: z.string(),
  text: z.string(),
});
export type MilestoneRow = z.infer<typeof MilestoneRowSchema>;

export const SynthesisRowSchema = RowBase.extend({
  kind: z.literal("synthesis"),
  text: z.string(),
  branches: z.array(
    z.object({
      threadId: ThreadIdSchema,
      title: z.string(),
      outcome: z.enum(["done", "dropped"]),
      summary: z.string(),
    }),
  ),
});
export type SynthesisRow = z.infer<typeof SynthesisRowSchema>;

export const PulledRowSchema = RowBase.extend({
  kind: z.literal("pulled"),
  via: PulledViaSchema,
  fromThreadId: ThreadIdSchema,
  title: z.string(),
  summary: z.string(),
  answer: z.object({ text: z.string(), from: z.enum(["copy", "records"]) }).optional(),
});
export type PulledRow = z.infer<typeof PulledRowSchema>;

/**
 * Files changed on the node's branch since it read them, from a `<canopy-notice>` block ahead of a
 * user message (pi-kit NO-3, NO-4). One line each: `↻ src/auth.ts changed since you read it
 * (landed by #4)`.
 */
export const ChangedFilesRowSchema = RowBase.extend({
  kind: z.literal("changedFiles"),
  at: TsSchema,
  files: z
    .array(
      z.object({
        path: z.string().min(1),
        /** The node whose change landed, when core knows it. */
        landedBy: z
          .object({
            threadId: ThreadIdSchema,
            title: z.string().min(1).optional(),
            /** The node's number in its tree, for `#4`. Absent: the row shows no number. */
            number: z.number().int().positive().optional(),
          })
          .optional(),
      }),
    )
    .min(1),
});
export type ChangedFilesRow = z.infer<typeof ChangedFilesRowSchema>;

/**
 * A sent review batch, from a `<canopy-review>` block in a user message (pi-kit RV-6, RV-7). The
 * card's preamble ("3 comments on 2 files") is counted from `comments`.
 */
export const ReviewBatchRowSchema = RowBase.extend({
  kind: z.literal("reviewBatch"),
  at: TsSchema,
  /** Ordered by file, line and side, as sent. */
  comments: z.array(SentReviewCommentSchema).min(1),
});
export type ReviewBatchRow = z.infer<typeof ReviewBatchRowSchema>;

/** One transcript row, ready to render. The adapter builds it on the server (CT-2). */
export const TranscriptRowSchema = z.discriminatedUnion("kind", [
  UserRowSchema,
  AssistantRowSchema,
  NoticeRowSchema,
  GapRowSchema,
  EarlierRowSchema,
  LiveRowSchema,
  QueuedRowSchema,
  FailureRowSchema,
  MilestoneRowSchema,
  SynthesisRowSchema,
  PulledRowSchema,
  ChangedFilesRowSchema,
  ReviewBatchRowSchema,
]);
export type TranscriptRow = z.infer<typeof TranscriptRowSchema>;
