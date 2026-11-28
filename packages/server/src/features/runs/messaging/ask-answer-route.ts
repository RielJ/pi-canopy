/**
 * `POST /threads/:id/ask-answer` (tree workflow C5b): the user answers the ask a node is parked on,
 * in the recipient's place. It signals the parked `ask` call as a `reply` does; the asker wakes
 * with "[Answer from the user]". No message is sent to the recipient.
 */
import { zValidator } from "@hono/zod-validator";
import { apiRoutes, type AckResponse } from "@pi-canopy/shared/api/endpoints";
import type { Hono } from "hono";
import type { z } from "zod";
import { apiErrorResponse } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import type { Messaging } from "@/features/journal/messaging/messaging";

const NOT_OPEN = {
  status: 409,
  code: "conflict",
  message: "That ask is no longer open",
} as const;

export function registerAskAnswerRoute(input: {
  readonly api: Hono<ApiEnv>;
  /** The thread exists and is not deleted. */
  readonly isLive: (threadId: string) => boolean;
  readonly messaging: () => Pick<Messaging, "answerAsUser">;
  /** 400 for a request that fails its schema. */
  readonly invalid: (error: z.core.$ZodError) => Response;
}): void {
  const { api, isLive, messaging, invalid } = input;
  const route = apiRoutes.answerAsk;
  api.post(
    route.path,
    zValidator("param", route.params, (result) =>
      result.success ? undefined : invalid(result.error),
    ),
    zValidator("json", route.body, (result) =>
      result.success ? undefined : invalid(result.error),
    ),
    async (c) => {
      const { id } = c.req.valid("param");
      const { askId, answer } = c.req.valid("json");
      if (!isLive(id)) {
        return apiErrorResponse({ status: 404, code: "not_found", message: "No such thread" });
      }
      const answered = await messaging().answerAsUser({ threadId: id, askId, answer });
      if (!answered) return apiErrorResponse(NOT_OPEN);
      return c.json({ ok: true } satisfies AckResponse, 202);
    },
  );
}
