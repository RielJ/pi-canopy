/** The routes that answer a node's cards and asks. */
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { Hono } from "hono";
import type { ApiEnv } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { Asks } from "../asks/asks";
import type { CardAnswers } from "./answer-card";

export function registerCardRoutes({
  api,
  answers,
  asks,
}: {
  api: Hono<ApiEnv>;
  answers: CardAnswers;
  asks: Pick<Asks, "answerAsUser">;
}): void {
  registerRoute<typeof contractRoutes.answerCard, ApiEnv>(
    api,
    contractRoutes.answerCard,
    ({ params, body }) => answers.answer({ cardId: params.cardId, answer: body.answer }),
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
