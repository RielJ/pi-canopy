/** The routes that answer a node's cards. */
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { Hono } from "hono";
import type { ApiEnv } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { CardAnswers } from "./answer-card";

export function registerCardRoutes({
  api,
  answers,
}: {
  api: Hono<ApiEnv>;
  answers: CardAnswers;
}): void {
  registerRoute<typeof contractRoutes.answerCard, ApiEnv>(
    api,
    contractRoutes.answerCard,
    ({ params, body }) => answers.answer({ cardId: params.cardId, answer: body.answer }),
  );
}
