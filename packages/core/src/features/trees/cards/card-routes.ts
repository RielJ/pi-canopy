/** The routes that answer cards and asks. */
import type { CardAnswer, CardId } from "@pi-canopy/shared/cards/cards";
import type { AnswerCardResponse } from "@pi-canopy/shared/cards/project-cards";
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { Hono } from "hono";
import type { ApiEnv } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { Asks } from "../asks/asks";
import { badRequest, type CardAnswers } from "./answer-card";

/** Answers a card that belongs to no node; undefined when it does not know the card. */
export type AnswerOtherCard = (
  cardId: CardId,
  answer: CardAnswer,
) => Promise<AnswerCardResponse | undefined>;

export function registerCardRoutes({
  api,
  answers,
  asks,
  answerOther,
}: {
  api: Hono<ApiEnv>;
  answers: CardAnswers;
  asks: Pick<Asks, "answerAsUser">;
  answerOther?: AnswerOtherCard | undefined;
}): void {
  registerRoute<typeof contractRoutes.answerCard, ApiEnv>(
    api,
    contractRoutes.answerCard,
    async ({ params: { cardId }, body: { answer, from } }) =>
      (await answerOther?.(cardId, answer)) ??
      answers.answer({ cardId, answer, ...(from === undefined ? {} : { from }) }),
  );
  registerRoute<typeof contractRoutes.decideApproval, ApiEnv>(
    api,
    contractRoutes.decideApproval,
    async ({ params, body }) => {
      const { cardId, approve, grant, allowAlways, note } = body;
      if (allowAlways === true) throw badRequest("This card cannot save the command.");
      await answers.answer({
        cardId,
        answer: {
          kind: "approval",
          approve,
          ...(grant === undefined ? {} : { grant }),
          ...(note === undefined ? {} : { note }),
        },
        from: params.id,
      });
      return { ok: true as const };
    },
  );
  registerRoute<typeof contractRoutes.answerAsk, ApiEnv>(
    api,
    contractRoutes.answerAsk,
    ({ params, body }) => {
      asks.answerAsUser({ askId: body.askId, answer: body.answer, from: params.id });
      return { ok: true as const };
    },
  );
}
