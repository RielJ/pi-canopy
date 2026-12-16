import { z } from "zod";
import { RequestIdSchema } from "../route";
import { AnswerableCardSchema, CardAnswerSchema, CardIdSchema } from "./cards";

/** `:cardId` of a card route. */
export const CardParamsSchema = z.object({ cardId: CardIdSchema });
export type CardParams = z.infer<typeof CardParamsSchema>;

/** The open cards of a project's Terminal tabs, oldest first. */
export const ListProjectCardsResponseSchema = z.object({ cards: z.array(AnswerableCardSchema) });
export type ListProjectCardsResponse = z.infer<typeof ListProjectCardsResponseSchema>;

/** `POST` body that answers a card. */
export const AnswerCardRequestSchema = z.object({
  requestId: RequestIdSchema,
  answer: CardAnswerSchema,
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
