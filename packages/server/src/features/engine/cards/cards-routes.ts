/**
 * Card routes: a project's open Terminal cards, and answering a card. Tree-node cards reach the
 * page on the tree's own topic (later slices); answering is the same route for both.
 */
import { zValidator } from "@hono/zod-validator";
import { apiRoutes } from "@pi-canopy/shared/api/endpoints";
import type { Hono } from "hono";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import { CardRefusal, type Cards } from "./cards";

const CODE = { 400: "bad_request", 404: "not_found", 409: "conflict" } as const;

export function registerCardRoutes({ api, cards }: { api: Hono<ApiEnv>; cards: () => Cards }) {
  const list = apiRoutes.listProjectCards;
  api.get(
    list.path,
    zValidator("param", list.params, (r) => (r.success ? undefined : badRequest(r.error))),
    (c) => c.json({ cards: cards().openInProject(c.req.valid("param").id) }),
  );

  const answer = apiRoutes.answerCard;
  api.post(
    answer.path,
    zValidator("param", answer.params, (r) => (r.success ? undefined : badRequest(r.error))),
    zValidator("json", answer.body, (r) => (r.success ? undefined : badRequest(r.error))),
    async (c) => {
      try {
        return c.json(await cards().answer(c.req.valid("param").cardId, c.req.valid("json")));
      } catch (error) {
        if (!(error instanceof CardRefusal)) throw error;
        return apiErrorResponse({
          status: error.status,
          code: CODE[error.status],
          message: error.message,
        });
      }
    },
  );
}
