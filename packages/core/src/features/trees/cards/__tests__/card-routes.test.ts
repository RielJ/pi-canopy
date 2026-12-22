/** `POST /cards/:cardId/answer` serves the cards of nodes and of whoever else has some. */
import type { CardAnswer } from "@pi-canopy/shared/cards/cards";
import { Hono } from "hono";
import { expect, it } from "vitest";
import type { ApiEnv } from "@/app/feature";
import { registerCardRoutes } from "../card-routes";

it("asks the other owner first, and the nodes for a card it does not know", async () => {
  const api = new Hono<ApiEnv>();
  const answer: CardAnswer = { kind: "text", text: "main" };
  registerCardRoutes({
    api,
    asks: { answerAsUser: () => {} },
    answers: {
      answer: async (args) => ({ answer: args.answer, delivery: "queued" }),
      askedAgain: () => {},
      turnEnded: () => {},
    },
    answerOther: async (id, given) =>
      id === "tab-card" ? { answer: given, delivery: "now" } : undefined,
  });
  const post = async (id: string): Promise<unknown> => {
    const res = await api.request(`/cards/${id}/answer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestId: "r1", answer }),
    });
    return res.json();
  };
  expect(await post("tab-card")).toEqual({ answer, delivery: "now" });
  expect(await post("node-card")).toEqual({ answer, delivery: "queued" });
});
