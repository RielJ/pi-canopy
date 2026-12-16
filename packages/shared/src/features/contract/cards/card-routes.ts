// CP3b-2: move schema into the contract
import { ProjectParamsSchema } from "../../api/endpoints";
import { AnswerCardRequestSchema, CardParamsSchema } from "../../engine/cards";
import type { ContractRoute } from "../route";
import { AnswerProjectCardResponseSchema, ListProjectCardsResponseSchema } from "./project-cards";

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
    response: AnswerProjectCardResponseSchema,
  },
} as const satisfies Record<string, ContractRoute>;
