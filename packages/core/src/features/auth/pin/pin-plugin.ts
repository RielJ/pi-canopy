/**
 * Sign in with a PIN on the machine canopy runs on. A better-auth plugin, so the session and its
 * cookie are made the same way a pairing link makes them.
 *
 * - `GET /api/auth/pin/status` says whether a PIN is set, and which command sets this server's.
 * - `POST /api/auth/pin/sign-in` checks it and creates an owner session.
 *
 * Neither knows who is calling: better-auth sees a `Request`, not the socket. `createApp` puts
 * {@link localOnly} in front of both, which refuses every other machine.
 */
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { MiddlewareHandler } from "hono";
import type { Logger } from "pino";
import { z } from "zod";
import type { PeerBindings } from "@/app/feature";
import { OWNER_EMAIL } from "../owner-email";
import { isLocalCaller } from "../shell-access/local-caller";
import type { PinStore } from "./pin-store";

/** Error codes the endpoints answer with; the web reads them. */
export const PIN_CODES = {
  notLocal: "PIN_NOT_LOCAL",
  notSet: "PIN_NOT_SET",
  wrong: "PIN_WRONG",
  locked: "PIN_LOCKED",
} as const;

/** Refuses a caller that is not on this machine, before better-auth sees the request. */
export const localOnly: MiddlewareHandler<{ Bindings: PeerBindings }> = async (c, next) => {
  const isLocal = isLocalCaller({
    remoteAddress: c.env?.incoming?.socket.remoteAddress,
    headers: c.req.raw.headers,
  });
  if (!isLocal) {
    return c.json(
      { code: PIN_CODES.notLocal, message: "The PIN works only on the machine canopy runs on." },
      403,
    );
  }
  return next();
};

export function pinSignIn({
  pins,
  command,
  log,
}: {
  pins: PinStore;
  /** What runs canopy's commands on this server's data: `<command> pin` sets the PIN. */
  command: string;
  log: Logger;
}) {
  return {
    id: "pi-canopy-pin",
    endpoints: {
      pinStatus: createAuthEndpoint("/pin/status", { method: "GET" }, async (ctx) =>
        ctx.json({ set: pins.isSet(), command }),
      ),
      signInWithPin: createAuthEndpoint(
        "/pin/sign-in",
        { method: "POST", requireHeaders: true, body: z.object({ pin: z.string().max(64) }) },
        async (ctx) => {
          const result = await pins.check(ctx.body.pin);
          switch (result.kind) {
            case "ok":
              break;
            case "not-set":
              throw new APIError("NOT_FOUND", {
                message: "No PIN is set",
                code: PIN_CODES.notSet,
              });
            case "wrong":
            case "locked": {
              log.warn({ result: result.kind, waitMs: result.waitMs }, "PIN sign-in refused");
              const isLocked = result.kind === "locked";
              // Not 401: the web takes that for a session that ended.
              throw new APIError(isLocked ? "TOO_MANY_REQUESTS" : "FORBIDDEN", {
                message: isLocked ? "Too many wrong PINs" : "Wrong PIN",
                code: isLocked ? PIN_CODES.locked : PIN_CODES.wrong,
                retryAfterSeconds: Math.ceil(result.waitMs / 1000),
              });
            }
            default: {
              const _exhaustive: never = result;
              return _exhaustive;
            }
          }
          const owner = await ctx.context.internalAdapter.findUserByEmail(OWNER_EMAIL);
          if (owner === null) throw new APIError("INTERNAL_SERVER_ERROR", { message: "no owner" });
          const session = await ctx.context.internalAdapter.createSession(owner.user.id, false);
          await setSessionCookie(ctx, { session, user: owner.user });
          log.info("signed in with the PIN");
          return ctx.json({ ok: true });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
