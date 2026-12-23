import { z } from "zod";
import { ThreadIdSchema } from "../keys";

/**
 * Which side of a diff a comment sits on. Added and unchanged lines take `new`; removed lines take
 * `old` and are sent as "removed line, as it was before the change" (pi-kit RV-4a).
 */
export const ReviewSideSchema = z.enum(["old", "new"]);
export type ReviewSide = z.infer<typeof ReviewSideSchema>;

const CommentFields = z.object({
  path: z.string().min(1),
  side: ReviewSideSchema,
  line: z.number().int().positive(),
  /** A range stays on one side of one hunk, so it counts on the same side as `line`. */
  endLine: z.number().int().positive().optional(),
  /** The code the comment quotes, as the commented side shows it. */
  quote: z.string(),
  text: z.string().regex(/\S/, "a comment needs words"),
  /** Outdated (RV-4b): a later turn changed or removed the line. The entry says "changed in turn N". */
  changedInTurn: z.number().int().positive().optional(),
});

const rangeInOrder = (c: { line: number; endLine?: number | undefined }): boolean =>
  c.endLine === undefined || c.endLine >= c.line;
const RANGE_ERROR = { message: "endLine is before line", path: ["endLine"] };

/** One review comment as it was sent: the `reviewBatch` row lists these (RV-6, RV-7). */
export const SentReviewCommentSchema = CommentFields.refine(rangeInOrder, RANGE_ERROR);
export type SentReviewComment = z.infer<typeof SentReviewCommentSchema>;

/** One comment in a draft batch (RV-4, RV-5). */
export const DraftReviewCommentSchema = CommentFields.extend({
  /** Made by the client, so it can edit or drop the comment before Send. */
  id: z.string().min(1).max(100),
  /**
   * The node the comment goes to: the one whose snapshot introduced the line, or the last one to
   * change it on a HEAD (RV-8). The user may change it before Send.
   */
  targetThreadId: ThreadIdSchema,
}).refine(rangeInOrder, RANGE_ERROR);
export type DraftReviewComment = z.infer<typeof DraftReviewCommentSchema>;
