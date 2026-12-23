import { z } from "zod";
import { ThreadIdSchema } from "../keys";
import { RequestIdSchema } from "../route";
import { CardAnswerSchema, CardIdSchema } from "./cards";

/** `:cardId` of a card route. */
export const CardParamsSchema = z.object({ cardId: CardIdSchema });
export type CardParams = z.infer<typeof CardParamsSchema>;

/** `POST` body that answers a card. */
export const AnswerCardRequestSchema = z.object({
  requestId: RequestIdSchema,
  answer: CardAnswerSchema,
  /** The thread it was answered on: the asking node (the default) or one above it (pi-kit NY-3). */
  from: ThreadIdSchema.optional(),
});
export type AnswerCardRequest = z.infer<typeof AnswerCardRequestSchema>;

/**
 * `answer` is the stored one, so answering an answered card returns the first answer. `delivery`
 * is `now` when the agent was still waiting and got it, `queued` when the agent had stopped
 * waiting: the answer then starts its next turn.
 */
export const AnswerCardResponseSchema = z.object({
  answer: CardAnswerSchema,
  delivery: z.enum(["now", "queued"]),
});
export type AnswerCardResponse = z.infer<typeof AnswerCardResponseSchema>;

/** The most files a checkout lists; `total` counts them all. */
export const CHECKOUT_MAX_FILES = 200;

export const CheckoutFileSchema = z.object({
  path: z.string().min(1),
  change: z.enum(["added", "modified", "deleted"]),
  /** Lines; null when they are not counted, as for a binary file. */
  added: z.number().int().nullable(),
  removed: z.number().int().nullable(),
});
export type CheckoutFile = z.infer<typeof CheckoutFileSchema>;

/** The project folder as it is now, for a Ready to build card (BU-8, BU-9). */
export const CheckoutViewSchema = z.object({
  /** The checked-out branch, which a worktree starts from; null when detached. */
  branch: z.string().nullable(),
  /** The session's base branch. A worktree starts from it when `branch` is null. */
  baseBranch: z.string().min(1),
  files: z.array(CheckoutFileSchema).max(CHECKOUT_MAX_FILES),
  total: z.number().int().nonnegative(),
  /** Why canopy cannot commit the files; null when it can, or when there are none. */
  commitProblem: z.string().nullable(),
  /** Changes when the files do. */
  version: z.string().min(1),
});
export type CheckoutView = z.infer<typeof CheckoutViewSchema>;
