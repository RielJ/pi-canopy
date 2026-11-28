import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { badRequest } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import { registerAskAnswerRoute } from "./ask-answer-route";

type Call = { threadId: string; askId: string; answer: string };

function app(open: { threadId: string; askId: string }) {
  const calls: Call[] = [];
  const api = new Hono<ApiEnv>();
  registerAskAnswerRoute({
    api,
    isLive: (id) => id === "12" || id === "13",
    messaging: () => ({
      answerAsUser: async (call) => {
        calls.push({ ...call });
        return call.threadId === open.threadId && call.askId === open.askId;
      },
    }),
    invalid: badRequest,
  });
  const post = (id: string, body: unknown) =>
    api.request(`/threads/${id}/ask-answer`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  return { calls, post };
}

const body = (askId: string, answer: string) => ({ requestId: "req-1", askId, answer });

describe("POST /threads/:id/ask-answer (C5b)", () => {
  it("answers the open ask with the trimmed text", async () => {
    const t = app({ threadId: "12", askId: "12:a" });
    const response = await t.post("12", body("12:a", "  Use --color-*.  "));
    expect(response.status).toBe(202);
    expect(t.calls).toEqual([{ threadId: "12", askId: "12:a", answer: "Use --color-*." }]);
  });
  it("is a 409 for an ask that is no longer open", async () => {
    const t = app({ threadId: "12", askId: "12:a" });
    expect((await t.post("13", body("12:a", "x"))).status).toBe(409);
  });
  it("is a 404 for an unknown thread and a 400 for an empty answer", async () => {
    const t = app({ threadId: "12", askId: "12:a" });
    expect((await t.post("99", body("12:a", "x"))).status).toBe(404);
    expect((await t.post("12", body("12:a", "   "))).status).toBe(400);
    expect(t.calls).toEqual([]);
  });
});
