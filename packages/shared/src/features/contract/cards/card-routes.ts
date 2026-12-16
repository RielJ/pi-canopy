import type { ContractRoute } from "../route";
import { ProjectParamsSchema } from "../route";
import {
  AnswerCardRequestSchema,
  AnswerCardResponseSchema,
  CardParamsSchema,
  ListProjectCardsResponseSchema,
} from "./project-cards";

/** The open cards of a project's Terminal tabs, and answering one. */
export const cardRoutes = {
  listProjectCards: {
    method: "GET",
    path: "/projects/:id/cards",
    params: ProjectParamsSchema,
    response: ListProjectCardsResponseSchema,
  },
  /** 409 `conflict` for a withdrawn card; an answered card returns its stored answer. */
  answerCard: {
    method: "POST",
    path: "/cards/:cardId/answer",
    params: CardParamsSchema,
    body: AnswerCardRequestSchema,
    response: AnswerCardResponseSchema,
  },
} as const satisfies Record<string, ContractRoute>;
