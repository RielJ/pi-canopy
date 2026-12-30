import { z } from "zod";
import {
  KeySchema,
  ProjectIdSchema,
  TagInputSchema,
  TagListInputSchema,
  ThreadIdSchema,
} from "../keys";
import { RequestIdSchema } from "../route";
import { BuildExecutionSchema, ThreadModeSchema } from "./thread-fields";

/** Bodies and queries of the thread routes (`thread-routes.ts`, `thread-action-routes.ts`). */

export const TextSchema = z.string().trim().min(1);
export const TitleSchema = z.string().trim().min(1).max(200);
/** Free text the agent reads (extra instructions, a split hint); bounded so it cannot flood the context. */
export const InstructionsSchema = z.string().trim().min(1).max(8000);

/** `GET /chats`. Query strings arrive as text. */
export const ListChatsQuerySchema = z.object({
  rootId: z.string().min(1).optional(),
  /** Only threads of this project. */
  projectId: ProjectIdSchema.optional(),
  /** Include archived threads. Default false. */
  archived: z.stringbool().optional(),
});
export type ListChatsQuery = z.infer<typeof ListChatsQuerySchema>;

export const ModelRefSchema = z.object({ provider: z.string(), id: z.string() });
export type ModelRef = z.infer<typeof ModelRefSchema>;

/** Each harness names its own levels (`ModelOption.thinkingLevels`), so this is a plain string. */
export const ThinkingLevelSchema = z.string().min(1);
export type ThinkingLevel = z.infer<typeof ThinkingLevelSchema>;

/** How a finished turn asks for the user: a question card, or plain text. */
export const NeedsYouModeSchema = z.enum(["ask_user", "text"]);
export type NeedsYouMode = z.infer<typeof NeedsYouModeSchema>;

/**
 * Run settings a new thread starts with, picked in the composer before the thread exists. Absent
 * fields inherit root, then global.
 */
export const NewThreadSettingsSchema = z.object({
  model: ModelRefSchema.optional(),
  thinkingLevel: ThinkingLevelSchema.optional(),
});
export type NewThreadSettings = z.infer<typeof NewThreadSettingsSchema>;

/** A change to a thread's run settings. `null` clears the thread's own value, so it inherits. */
export const RunSettingsPatchSchema = z.object({
  model: ModelRefSchema.nullable().optional(),
  thinkingLevel: ThinkingLevelSchema.nullable().optional(),
  needsYouMode: NeedsYouModeSchema.nullable().optional(),
  buildExecution: BuildExecutionSchema.nullable().optional(),
  /** Start the completion turn when a build run succeeds. Branches only. */
  autoComplete: z.boolean().nullable().optional(),
  /** Added to the agent's system context. */
  extraInstructions: InstructionsSchema.nullable().optional(),
});
export type RunSettingsPatch = z.infer<typeof RunSettingsPatchSchema>;

export const PatchThreadRequestSchema = z
  .object({
    requestId: RequestIdSchema,
    title: TitleSchema.optional(),
    mode: ThreadModeSchema.optional(),
    dependsOn: z.array(ThreadIdSchema).optional(),
    /** Archiving also stops the thread from starting on its own. */
    archived: z.boolean().optional(),
    settings: RunSettingsPatchSchema.optional(),
    /** Replaces the thread's tags. A tag that becomes a user tag leaves `suggestedTags`. */
    tags: TagListInputSchema.optional(),
  })
  .refine(
    (b) =>
      b.title !== undefined ||
      b.mode !== undefined ||
      b.dependsOn !== undefined ||
      b.archived !== undefined ||
      b.settings !== undefined ||
      b.tags !== undefined,
    { message: "PATCH needs at least one field to change" },
  );
export type PatchThreadRequest = z.infer<typeof PatchThreadRequestSchema>;

/** A new place below the same lead, for a node that has not started. */
export const MoveThreadRequestSchema = z.object({
  requestId: RequestIdSchema,
  to: z.union([
    /** Right after this node, which it then waits for. Null: after none. */
    z.strictObject({ afterId: ThreadIdSchema.nullable() }),
    /** Right before this node, which has not started either. */
    z.strictObject({ beforeId: ThreadIdSchema }),
  ]),
  /** The nodes after it stay and close the gap. Default: they move along. */
  only: z.boolean().optional(),
});
export type MoveThreadRequest = z.infer<typeof MoveThreadRequestSchema>;

/** Accept or dismiss one suggested tag. */
export const TagRequestSchema = z.object({ requestId: RequestIdSchema, tag: TagInputSchema });
export type TagRequest = z.infer<typeof TagRequestSchema>;

/** `confirm` must equal the thread's title. */
export const DeleteThreadRequestSchema = z.object({
  requestId: RequestIdSchema,
  confirm: z.string(),
});
export type DeleteThreadRequest = z.infer<typeof DeleteThreadRequestSchema>;

/** Fork at the transcript row `anchorKey`. Absent: at the latest row. */
export const ForkRequestSchema = z.object({
  requestId: RequestIdSchema,
  anchorKey: KeySchema.optional(),
  title: TitleSchema,
  execution: BuildExecutionSchema.optional(),
  mode: ThreadModeSchema.optional(),
});
export type ForkRequest = z.infer<typeof ForkRequestSchema>;

/** Split with AI at the transcript row `anchorKey`. Absent: at the latest row. */
export const SplitRequestSchema = z.object({
  requestId: RequestIdSchema,
  hint: InstructionsSchema.optional(),
  anchorKey: KeySchema.optional(),
  execution: BuildExecutionSchema.optional(),
  mode: ThreadModeSchema.optional(),
});
export type SplitRequest = z.infer<typeof SplitRequestSchema>;

export const SideQuestRequestSchema = z.object({
  requestId: RequestIdSchema,
  title: TitleSchema,
  instruction: TextSchema.optional(),
  mode: ThreadModeSchema.optional(),
});
export type SideQuestRequest = z.infer<typeof SideQuestRequestSchema>;

export const AddBranchRequestSchema = z.object({
  requestId: RequestIdSchema,
  title: TitleSchema,
  brief: TextSchema,
  mode: ThreadModeSchema,
  /** Threads of the same tree the branch waits on. */
  dependsOn: z.array(ThreadIdSchema).optional(),
  /**
   * The branch it comes after, which it also waits on. Null: none. Absent: the one of `dependsOn`
   * furthest down.
   */
  afterId: ThreadIdSchema.nullable().optional(),
  /** It takes the place of this branch, which has not started and then comes after it. */
  beforeId: ThreadIdSchema.optional(),
  /** Without it the branch inherits its parent's setting. */
  execution: BuildExecutionSchema.optional(),
});
export type AddBranchRequest = z.infer<typeof AddBranchRequestSchema>;

export const CompleteRequestSchema = z.object({
  requestId: RequestIdSchema,
  summary: TextSchema.optional(),
});
export type CompleteRequest = z.infer<typeof CompleteRequestSchema>;

/**
 * What happens to the nodes that come after a dropped one and have not started: they keep their
 * place, they take its place, or they are dropped too.
 */
export const AfterDropSchema = z.enum(["stay", "up", "drop"]);
export type AfterDrop = z.infer<typeof AfterDropSchema>;

export const DropRequestSchema = z.object({
  requestId: RequestIdSchema,
  reason: TextSchema.optional(),
  /** Absent: `stay`. */
  after: AfterDropSchema.optional(),
});
export type DropRequest = z.infer<typeof DropRequestSchema>;

export const PullSummaryRequestSchema = z.object({
  requestId: RequestIdSchema,
  fromThreadId: ThreadIdSchema,
});
export type PullSummaryRequest = z.infer<typeof PullSummaryRequestSchema>;

export const CompactRequestSchema = z.object({
  requestId: RequestIdSchema,
  instructions: TextSchema.optional(),
});
export type CompactRequest = z.infer<typeof CompactRequestSchema>;

/** `POST /fork-groups/:groupId/…` */
export const ForkGroupParamsSchema = z.object({ groupId: z.string().min(1) });
export type ForkGroupParams = z.infer<typeof ForkGroupParamsSchema>;

export const CreatedThreadResponseSchema = z.object({ threadId: ThreadIdSchema });
export type CreatedThreadResponse = z.infer<typeof CreatedThreadResponseSchema>;
