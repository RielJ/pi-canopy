/**
 * `GET /server/restart` and `POST /server/restart` (install spec FR-29, W7). GET lists the live
 * threads that go on without the server during a restart, and whether a recipe relaunches the server. POST, when supervised,
 * acks first and then starts the restart through the {@link RestartTrigger}. Unsupervised it is a
 * 409, since nothing would start the server again. A POST while a restart or shutdown is already
 * under way is a no-op ack.
 */
import { ServerResponse } from "node:http";
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { LiveThreadRef } from "@pi-canopy/shared/projects/project";
import type { Logger } from "pino";
import { ApiRouteError } from "@/app/errors";
import type { ApiEnv, ServerFeature } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { RestartTrigger } from "./restart-trigger";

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
  /** The live threads that go on without the server during a restart, read per GET. */
  runningThreads: () => Promise<LiveThreadRef[]> | LiveThreadRef[];
  /** `runServer`'s trigger, attached to its graceful shutdown. */
  trigger: Pick<RestartTrigger, "request">;
  /** Default: {@link isSupervised} on `process.env`. */
  supervised?: boolean;
}): ServerFeature {
  return {
    name: "restart",
    routes({ api, log }) {
      registerRoute<typeof contractRoutes.restartStatus, ApiEnv>(
        api,
        contractRoutes.restartStatus,
        async () => ({ runningThreads: await runningThreads(), supervised }),
      );
      registerRoute<typeof contractRoutes.restartServer, ApiEnv>(
        api,
        contractRoutes.restartServer,
        ({ body, context }) => {
          if (!supervised) {
            throw new ApiRouteError({
              status: 409,
              code: "conflict",
              message: NOT_SUPERVISED_MESSAGE,
            });
          }
          log.info({ requestId: body.requestId }, "server restart requested");
          afterResponse(context.env, () => {
            if (!trigger.request()) {
              log.info({ requestId: body.requestId }, "restart or shutdown already under way");
            }
          });
          return { ok: true };
        },
      );
    },
  };
}
