import type { ContractRoute } from "../route";
import {
  AnswerCardRequestSchema,
  AnswerCardResponseSchema,
  CardParamsSchema,
} from "./project-cards";

/** Answering a card. */
export const cardRoutes = {
  /** 409 `conflict` for a withdrawn card; an answered card returns its stored answer. */
  answerCard: {
    method: "POST",
    path: "/cards/:cardId/answer",
    params: CardParamsSchema,
    body: AnswerCardRequestSchema,
    response: AnswerCardResponseSchema,
  },
} as const satisfies Record<string, ContractRoute>;
