/** The routes that talk to a node: send, stop, start, compact, retry, commands. */
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { Hono } from "hono";
import type { ApiEnv } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { AckOnce } from "../create/ack-once";
import type { NodeMessages } from "./send-message";

export function registerMessageRoutes({
  api,
  messages,
  once,
}: {
  api: Hono<ApiEnv>;
  messages: NodeMessages;
  once: AckOnce;
}): void {
  registerRoute<typeof contractRoutes.sendMessage, ApiEnv>(
    api,
    contractRoutes.sendMessage,
    ({ params: { id }, body }) =>
      once({
        route: "sendMessage",
        threadId: id,
        requestId: body.requestId,
        work: () => messages.send(id, body),
      }),
  );
  registerRoute<typeof contractRoutes.abort, ApiEnv>(
    api,
    contractRoutes.abort,
    ({ params: { id }, body }) =>
      once({
        route: "abort",
        threadId: id,
        requestId: body.requestId,
        work: () => messages.abort(id),
      }),
  );
  registerRoute<typeof contractRoutes.startThread, ApiEnv>(
    api,
    contractRoutes.startThread,
    ({ params: { id }, body }) =>
      once({
        route: "startThread",
        threadId: id,
        requestId: body.requestId,
        work: (saveReply) => messages.start(id, saveReply),
      }),
  );
  registerRoute<typeof contractRoutes.compact, ApiEnv>(
    api,
    contractRoutes.compact,
    ({ params: { id }, body: { requestId, instructions } }) =>
      once({
        route: "compact",
        threadId: id,
        requestId,
        work: () => messages.compact(id, { requestId, instructions }),
      }),
  );
  registerRoute<typeof contractRoutes.threadCommands, ApiEnv>(
    api,
    contractRoutes.threadCommands,
    async ({ params: { id } }) => ({ commands: [...(await messages.commands(id))] }),
  );
  registerRoute<typeof contractRoutes.retry, ApiEnv>(
    api,
    contractRoutes.retry,
    ({ params: { id }, body: { requestId } }) =>
      once({
        route: "retry",
        threadId: id,
        requestId,
        work: () => messages.retry(id, requestId),
      }),
  );
}
