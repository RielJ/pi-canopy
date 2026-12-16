import { z } from "zod";
import { RequestIdSchema } from "../route";
import { ThreadIdSchema, TsSchema } from "../keys";
import { DraftReviewCommentSchema } from "./review-comment";

/**
 * A feature root's review gate before graft (pi-kit RS-1). Trees that cannot graft have none.
 * `not_ready`: a node is not completed. `ready_for_review`: Graft into main would be offered.
 * `approved`: the user approved; a new turn anywhere in the tree resets it (RS-4).
 */
export const REVIEW_STATES = ["not_ready", "ready_for_review", "approved"] as const;
export const ReviewStateSchema = z.enum(REVIEW_STATES);
export type ReviewState = z.infer<typeof ReviewStateSchema>;

/**
 * The review gate as the HEAD's Changes header shows it. `not_ready` carries the tree's progress
 * ("3 of 4 nodes done · approve once every node is done", RS-2).
 */
export const ReviewViewSchema = z.discriminatedUnion("state", [
  z
    .object({
      state: z.literal("not_ready"),
      nodesDone: z.number().int().min(0),
      nodesTotal: z.number().int().positive(),
    })
    .refine((v) => v.nodesDone <= v.nodesTotal, { message: "more nodes done than in the tree" }),
  z.object({ state: z.literal("ready_for_review") }),
  z.object({ state: z.literal("approved"), approvedAt: TsSchema }),
]);
export type ReviewView = z.infer<typeof ReviewViewSchema>;

/** The draft batch core keeps per node (RV-5). `updatedAt` is null before the first comment. */
export const ReviewDraftSchema = z.object({
  comments: z.array(DraftReviewCommentSchema),
  updatedAt: TsSchema.nullable(),
});
export type ReviewDraft = z.infer<typeof ReviewDraftSchema>;

/** Replaces the whole draft. The client saves shortly after each change. */
export const PutReviewDraftRequestSchema = z.object({
  requestId: RequestIdSchema,
  comments: z.array(DraftReviewCommentSchema),
});
export type PutReviewDraftRequest = z.infer<typeof PutReviewDraftRequestSchema>;

/** One batch per target node (RV-8). A failed send keeps the draft. */
export const SendReviewResponseSchema = z.object({
  batches: z
    .array(
      z.object({
        threadId: ThreadIdSchema,
        commentCount: z.number().int().positive(),
      }),
    )
    .min(1),
});
export type SendReviewResponse = z.infer<typeof SendReviewResponseSchema>;
