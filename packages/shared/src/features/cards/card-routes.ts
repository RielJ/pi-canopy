import type { ContractRoute } from "../route";
import {
  AnswerCardRequestSchema,
  AnswerCardResponseSchema,
  CardParamsSchema,
  CheckoutViewSchema,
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
  /** The project folder an open Ready to build card asks about. 409 `conflict` once answered. */
  cardCheckout: {
    method: "GET",
    path: "/cards/:cardId/checkout",
    params: CardParamsSchema,
    response: CheckoutViewSchema,
  },
} as const satisfies Record<string, ContractRoute>;
