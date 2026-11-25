/**
 * `GET /server/restart` and `POST /server/restart` (install spec FR-29, W7). GET lists the runs a
 * restart pauses and whether a recipe relaunches the server. POST, when supervised, acks first and
 * then starts the restart: it waits for the tool calls in flight, then the graceful shutdown, then
 * exit {@link RESTART_EXIT_CODE}. Unsupervised it is a 409, since nothing would start the server
 * again. A POST while a restart or shutdown is already under way is a no-op ack.
 *
 * The feature also installs the `canopy-restart` extension, selected by every conversation: the
 * trigger's `beforeTool` / `afterTool` hooks that count the tool calls in flight.
 */
import { ServerResponse } from "node:http";
import { defineExtension, hook, ToolTask } from "@earendil-works/pi-durable";
import { zValidator } from "@hono/zod-validator";
import { type AckResponse, apiRoutes } from "@pi-canopy/shared/api/endpoints";
import type { RestartStatusResponse } from "@pi-canopy/shared/installs/install";
import type { LiveThreadRef } from "@pi-canopy/shared/projects/project";
import type { Logger } from "pino";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import type { RestartTrigger } from "./restart-trigger";

/** The extension that holds the restart trigger's tool-counting hooks. */
const RESTART_EXTENSION = "canopy-restart";

/** The env var the `just` recipes set when they relaunch the server on exit code 75. */
export const SUPERVISED_ENV = "PI_CANOPY_SUPERVISED";

export const NOT_SUPERVISED_MESSAGE =
  "This server was not started by a recipe that relaunches it (just canopy, just server, just dev or just start). Stop it and start it again by hand.";

/** Whether the process runs under a relaunching recipe: `PI_CANOPY_SUPERVISED=1`. */
export function isSupervised(env: NodeJS.ProcessEnv = process.env): boolean {
  return env[SUPERVISED_ENV] === "1";
}

/**
 * The `SIGUSR2` handler (`just release` sends it after the swap): a restart, the same as
 * `POST /server/restart`. Unsupervised it only logs, the same as the POST's 409.
 */
export function restartSignalHandler({
  trigger,
  log,
  supervised = isSupervised(),
}: {
  trigger: Pick<RestartTrigger, "request">;
  log: Pick<Logger, "info" | "warn">;
  supervised?: boolean;
}): () => void {
  return () => {
    if (!supervised) {
      log.warn("SIGUSR2: not restarting, no recipe would start this server again");
      return;
    }
    log.info("SIGUSR2: restart requested");
    if (!trigger.request()) log.info("restart or shutdown already under way");
  };
}

/**
 * Runs `then` once the response is handed to the OS (`@hono/node-server` passes the Node response
 * as `env.outgoing`), so the shutdown's `closeAllConnections()` cannot cut the ack. Without a Node
 * response (`app.request` in tests) it runs on the next turn of the event loop.
 */
function afterResponse(env: unknown, then: () => void): void {
  const outgoing =
    typeof env === "object" && env !== null && "outgoing" in env ? env.outgoing : undefined;
  if (outgoing instanceof ServerResponse) outgoing.once("close", then);
  else setImmediate(then);
}

export function createRestartFeature({
  runningThreads,
  trigger,
  supervised = isSupervised(),
}: {
  /** The threads with an active run, read per GET (see `runningThreadRefs`). */
  runningThreads: () => LiveThreadRef[];
  /** `runServer`'s trigger, attached to its graceful shutdown. */
  trigger: Pick<RestartTrigger, "request" | "toolHooks">;
  /** Default: {@link isSupervised} on `process.env`. */
  supervised?: boolean;
}): ServerFeature {
  return {
    name: "restart",
    harness: () => ({
      extensions: [
        defineExtension({
          name: RESTART_EXTENSION,
          hooks: [hook(ToolTask, trigger.toolHooks)],
        }),
      ],
    }),
    routes({ api, log }) {
      api.get(apiRoutes.restartStatus.path, (c) =>
        c.json({ runningThreads: runningThreads(), supervised } satisfies RestartStatusResponse),
      );
      api.post(
        apiRoutes.restartServer.path,
        zValidator("json", apiRoutes.restartServer.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        (c) => {
          if (!supervised) {
            return apiErrorResponse({
              status: 409,
              code: "conflict",
              message: NOT_SUPERVISED_MESSAGE,
            });
          }
          const { requestId } = c.req.valid("json");
          log.info({ requestId }, "server restart requested");
          afterResponse(c.env, () => {
            if (!trigger.request())
              log.info({ requestId }, "restart or shutdown already under way");
          });
          return c.json({ ok: true } satisfies AckResponse);
        },
      );
    },
  };
}
