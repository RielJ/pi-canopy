import { z } from "zod";
import { KeySchema, SeqSchema, ThreadIdSchema, TsSchema } from "../keys";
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
]);
export type TranscriptRow = z.infer<typeof TranscriptRowSchema>;
