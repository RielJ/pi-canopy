/**
 * Which devices may open shells (spec SH-7). A shell gives full control of this machine, so a paired
 * device starts without it, and only the machine canopy runs on can allow it: if any paired device
 * could, a stolen phone would allow itself.
 */
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { Context } from "hono";
import { ApiRouteError } from "@/app/errors";
import type { ApiEnv, ServerFeature } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import { setDeviceShells } from "../owner";
import type { AuthSession } from "../session";
import { isLocalCaller } from "./local-caller";

/** Whether this device may open shells: it is this machine, or the owner allowed it. */
export function mayOpenShells({
  local,
  session,
}: {
  local: boolean;
  session: AuthSession;
}): boolean {
  return local || session.session.shellAccess === true;
}

function isLocalRequest(context: Context<ApiEnv>): boolean {
  return isLocalCaller({
    remoteAddress: context.env?.incoming?.socket.remoteAddress,
    headers: context.req.raw.headers,
  });
}

/** 403s a device that may not open shells. */
export function requireShellAccess(context: Context<ApiEnv>): void {
  const local = isLocalRequest(context);
  if (mayOpenShells({ local, session: context.var.session })) return;
  throw new ApiRouteError({
    status: 403,
    code: "shells_off",
    message:
      "Shells are off on this device. Turn them on in Settings on the machine canopy runs on.",
  });
}

export function createShellAccessFeature({
  onChanged,
}: {
  /** A device was allowed or stopped; its open shells must be checked now. */
  onChanged?: () => void;
} = {}): ServerFeature {
  return {
    name: "shell-access",
    routes({ api, auth, log }) {
      registerRoute<typeof contractRoutes.thisDevice, ApiEnv>(
        api,
        contractRoutes.thisDevice,
        ({ context }) => {
          const local = isLocalRequest(context);
          return { local, shells: mayOpenShells({ local, session: context.var.session }) };
        },
      );

      registerRoute<typeof contractRoutes.setDeviceShells, ApiEnv>(
        api,
        contractRoutes.setDeviceShells,
        async ({ params, body, context }) => {
          if (!isLocalRequest(context)) {
            throw new ApiRouteError({
              status: 403,
              code: "local_only",
              message: "Change shell access on the machine canopy runs on.",
            });
          }
          const { allowed } = body;
          if (!(await setDeviceShells({ auth, sessionId: params.id, allowed }))) {
            throw new ApiRouteError({
              status: 404,
              code: "not_found",
              message: "That device is no longer signed in.",
            });
          }
          log.info({ sessionId: params.id, allowed }, "shell access changed");
          onChanged?.();
          return { ok: true as const };
        },
      );
    },
  };
}
