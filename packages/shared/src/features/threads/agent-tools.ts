import { z } from "zod";
import { PlanBranchKeySchema } from "./plan";
import { TagListInputSchema, TagSchema } from "./tags";
import { ThreadModeSchema } from "./thread-fields";

/**
 * Parameter and result schemas for the pi-canopy agent tools (spec FR-15, FR-16). The server
 * offers the model `z.toJSONSchema(<Args>, { io: "input" })` and parses the call's arguments with
 * the same schema. The result schemas type the tool result's `details`, which the transcript keeps.
 */

const Title = z.string().trim().min(1).max(200);
const Text = z.string().trim().min(1);

export const PROPOSE_THREADS_TOOL_NAME = "propose_threads";
export const WRITE_SUMMARY_TOOL_NAME = "write_summary";
export const SUGGEST_TAGS_TOOL_NAME = "suggest_tags";

/**
 * The `propose_threads` tool-result text once the call has written a pending plan (W12.1). The
 * agent ends its turn after it.
 */
export const PROPOSE_THREADS_RESULT_TEXT =
  "Plan shown to the user. Branches are created only if they press Launch.";

/** Most branches one `propose_threads` call may create. */
export const MAX_PROPOSED_THREADS = 20;

export const ProposedThreadSchema = z.strictObject({
  title: Title.describe("Short title for the branch card."),
  brief: Text.describe("Goal, relevant context, and constraints for the branch agent."),
  mode: ThreadModeSchema.describe("discuss to explore and decide; build to change code."),
  dependsOnTitles: z
    .array(Title)
    .optional()
    .describe(
      "Titles of sibling branches that must be Done first: branches in this call or already in " +
        "your open fork group. Exact titles.",
    ),
  tags: TagListInputSchema.optional().describe(
    "Tags for the branch: lowercase words joined by -, at most 8.",
  ),
});
export type ProposedThread = z.infer<typeof ProposedThreadSchema>;

/**
 * `propose_threads` arguments (FR-15): creates DRAFT branches in the caller's open fork group.
 * Titles are unique within one call so `dependsOnTitles` resolves without ambiguity
 * (`resolveDependsOnTitles`).
 */
export const ProposeThreadsArgsSchema = z.strictObject({
  threads: z
    .array(ProposedThreadSchema)
    .min(1)
    .max(MAX_PROPOSED_THREADS)
    .refine((threads) => new Set(threads.map((t) => t.title)).size === threads.length, {
      message: "titles must be unique within one call",
    }),
});
export type ProposeThreadsArgs = z.infer<typeof ProposeThreadsArgsSchema>;

/**
 * `propose_threads` result `details` while the tool still creates DRAFT branches directly (M2).
 * The M5 plan flow returns `ProposePlanResultSchema` instead; this schema goes once the server
 * switches. A replay after a crash returns the same ids (found by `api.taskId`).
 */
export const ProposeThreadsResultSchema = z.object({
  /** The fork group the branches joined. */
  forkGroupId: z.string().min(1),
  threads: z.array(z.object({ threadId: z.string().min(1), title: z.string() })).min(1),
});
export type ProposeThreadsResult = z.infer<typeof ProposeThreadsResultSchema>;

/**
 * `propose_threads` result `details` in the plan flow (W12, FR-15): the pending plan it wrote.
 * Branch keys are `planBranchKey(i)` in call order; `dependsOnTitles` become `branch` dependencies
 * (titles in the call) or `thread` dependencies (titles of branches already in the open fork
 * group). A replay after a crash (same `api.taskId`) returns the same plan and writes nothing.
 */
export const ProposePlanResultSchema = z.object({
  planId: z.string().min(1),
  branches: z.array(z.object({ key: PlanBranchKeySchema, title: z.string() })).min(1),
});
export type ProposePlanResult = z.infer<typeof ProposePlanResultSchema>;

/**
 * `suggest_tags` arguments (FR-11a): tags the agent suggests for its own thread. Input is
 * normalised like user input; still-invalid tags fail the call.
 */
export const SuggestTagsArgsSchema = z.strictObject({
  tags: TagListInputSchema.pipe(z.array(TagSchema).min(1)).describe(
    "1 to 8 tags for this thread: lowercase words joined by -, e.g. auth-flow.",
  ),
});
export type SuggestTagsArgs = z.infer<typeof SuggestTagsArgsSchema>;

/**
 * `suggest_tags` result `details`. `added` joined `suggestedTags`; `skipped` were already in
 * `tags` or `suggestedTags`, or were dismissed by the user (never suggested again).
 */
export const SuggestTagsResultSchema = z.object({
  added: z.array(TagSchema),
  skipped: z.array(TagSchema),
  /** The thread's `suggestedTags` after the call. */
  suggestedTags: z.array(TagSchema),
});
export type SuggestTagsResult = z.infer<typeof SuggestTagsResultSchema>;

/** `write_summary` arguments (FR-16). Used only in the completion turn. */
export const WriteSummaryArgsSchema = z.strictObject({
  summary: Text.describe(
    "The branch result: decisions, open questions, and for build threads the branch name, " +
      "commits, and changed files.",
  ),
});
export type WriteSummaryArgs = z.infer<typeof WriteSummaryArgsSchema>;

/** `write_summary` result `details`: the summary as stored in `ThreadDoc.summary`. */
export const WriteSummaryResultSchema = z.object({ summary: z.string().min(1) });
export type WriteSummaryResult = z.infer<typeof WriteSummaryResultSchema>;
