import { z } from "zod";

/**
 * Which side of a diff a comment sits on. Added and unchanged lines take `new`; removed lines take
 * `old` and are sent as "removed line, as it was before the change" (pi-kit RV-4a).
 */
export const ReviewSideSchema = z.enum(["old", "new"]);
export type ReviewSide = z.infer<typeof ReviewSideSchema>;

/**
 * One review comment as it was sent: the `reviewBatch` row lists these (RV-6, RV-7). A range stays
 * on one side of one hunk, so `endLine` counts on the same side as `line`.
 */
export const SentReviewCommentSchema = z
  .object({
    path: z.string().min(1),
    side: ReviewSideSchema,
    line: z.number().int().positive(),
    endLine: z.number().int().positive().optional(),
    /** The code the comment quotes, as the commented side shows it. */
    quote: z.string(),
    text: z.string().min(1),
    /** Outdated (RV-4b): a later turn changed or removed the line. The entry says "changed in turn N". */
    changedInTurn: z.number().int().positive().optional(),
  })
  .refine((c) => c.endLine === undefined || c.endLine >= c.line, {
    message: "endLine is before line",
    path: ["endLine"],
  });
export type SentReviewComment = z.infer<typeof SentReviewCommentSchema>;
