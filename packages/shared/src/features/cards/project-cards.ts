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
