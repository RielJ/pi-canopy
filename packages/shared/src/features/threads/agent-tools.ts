import { z } from "zod";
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
 * `propose_threads` result `details`: the created branches in call order. A replay after a crash
 * returns the same ids (found by `api.taskId`) and creates nothing new.
 */
export const ProposeThreadsResultSchema = z.object({
  /** The fork group the branches joined. */
  forkGroupId: z.string().min(1),
  threads: z.array(z.object({ threadId: z.string().min(1), title: z.string() })).min(1),
});
export type ProposeThreadsResult = z.infer<typeof ProposeThreadsResultSchema>;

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
