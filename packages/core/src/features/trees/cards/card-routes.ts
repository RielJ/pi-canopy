/** The routes that answer cards and asks. */
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { Hono } from "hono";
import type { ApiEnv } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { Asks } from "../asks/asks";
import { badRequest, type CardAnswers } from "./answer-card";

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
    ({ params: { cardId }, body: { answer, from } }) =>
      answers.answer({ cardId, answer, ...(from === undefined ? {} : { from }) }),
  );
  registerRoute<typeof contractRoutes.cardCheckout, ApiEnv>(
    api,
    contractRoutes.cardCheckout,
    ({ params: { cardId } }) => answers.checkout(cardId),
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
