/**
 * Sign in with Tailscale: a device on the owner's tailnet, opening pi-canopy through `tailscale
 * serve`, gets a session without a pairing link. A better-auth plugin, so the session and its
 * cookie are made the same way a pairing link makes them.
 *
 * - `POST /api/auth/tailscale/sign-in` checks the caller ({@link resolveTailscaleCaller}), refuses a
 *   blocked device, and creates an owner session stamped with the device's Tailscale node id and name.
 * - A session deleted before it expired (Revoke in Settings, Sign out, `sessions revoke --all`)
 *   blocks its device, so revoking it means something. An expired session's cleanup blocks nothing.
 * - Pairing a device with a link through Serve unblocks it and stamps its session too.
 *
 * Endpoint and hook API: better-auth 1.7.27 `createAuthEndpoint`, `setSessionCookie`
 * (`dist/cookies/index.mjs`), `internalAdapter.createSession`/`updateSession`
 * (`@better-auth/core/dist/types/context.d.mts:88`), session `delete.after` database hooks, which
 * receive each deleted row (`dist/db/with-hooks.mjs:115-185`).
 */
import type { DatabaseSync } from "node:sqlite";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthEndpoint, createAuthMiddleware, isAPIError } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import type { Logger } from "pino";
import { z } from "zod";
import { OWNER_EMAIL } from "../owner-email";
import { openBlockedDevices } from "./blocked-devices";
import { resolveTailscaleCaller, type TailscaleSignInPolicy } from "./caller";

/** Error codes the sign-in endpoint answers with; the web reads them. */
export const TAILSCALE_SIGN_IN_CODES = {
  off: "TAILSCALE_SIGN_IN_OFF",
  refused: "TAILSCALE_SIGN_IN_REFUSED",
  deviceSignedOut: "TAILSCALE_DEVICE_SIGNED_OUT",
} as const;

/** The session columns this plugin adds. */
const StampedSessionSchema = z.object({
  tailscaleNodeId: z.string().min(1),
  tailscaleDeviceName: z.string().nullish(),
  expiresAt: z.coerce.date(),
});

export function tailscaleSignIn({
  database,
  policy,
  log,
  now = Date.now,
}: {
  database: DatabaseSync;
  /** Absent: the endpoint answers 404, and pairing stamps nothing. Revoking still blocks. */
  policy: TailscaleSignInPolicy | undefined;
  log: Logger;
  now?: () => number;
}) {
  const blocked = openBlockedDevices(database);
  return {
    id: "pi-canopy-tailscale",
    schema: {
      session: {
        fields: {
          tailscaleNodeId: { type: "string", required: false, input: false },
          tailscaleDeviceName: { type: "string", required: false, input: false },
        },
      },
    },
    init: () => ({
      options: {
        databaseHooks: {
          session: {
            delete: {
              after: async (session) => {
                const stamped = StampedSessionSchema.safeParse(session);
                if (!stamped.success || stamped.data.expiresAt.getTime() <= now()) return;
                const name = stamped.data.tailscaleDeviceName ?? stamped.data.tailscaleNodeId;
                blocked.block({ nodeId: stamped.data.tailscaleNodeId, name, now: now() });
                log.info({ device: name }, "tailscale device signed out; it must pair again");
              },
            },
          },
        },
      },
    }),
    endpoints: {
      signInWithTailscale: createAuthEndpoint(
        "/tailscale/sign-in",
        { method: "POST", requireHeaders: true },
        async (ctx) => {
          if (policy === undefined) {
            throw new APIError("NOT_FOUND", {
              message: "Tailscale sign-in is off",
              code: TAILSCALE_SIGN_IN_CODES.off,
            });
          }
          const caller = await resolveTailscaleCaller({ headers: ctx.headers, policy });
          if (caller.kind === "refused") {
            log.info({ reason: caller.reason }, "tailscale sign-in refused");
            throw new APIError("FORBIDDEN", {
              message: `Tailscale sign-in refused: ${caller.reason}`,
              code: TAILSCALE_SIGN_IN_CODES.refused,
            });
          }
          const { node } = caller;
          if (blocked.isBlocked(node.nodeId)) {
            throw new APIError("FORBIDDEN", {
              message: "This device was signed out. Pair it again with a link.",
              code: TAILSCALE_SIGN_IN_CODES.deviceSignedOut,
            });
          }
          const owner = await ctx.context.internalAdapter.findUserByEmail(OWNER_EMAIL);
          if (owner === null) throw new APIError("INTERNAL_SERVER_ERROR", { message: "no owner" });
          const session = await ctx.context.internalAdapter.createSession(owner.user.id, false, {
            tailscaleNodeId: node.nodeId,
            tailscaleDeviceName: node.name,
          });
          await setSessionCookie(ctx, { session, user: owner.user });
          log.info({ device: node.name }, "tailscale device signed in");
          return ctx.json({ device: node.name });
        },
      ),
    },
    hooks: {
      after: [
        {
          matcher: (ctx) => ctx.path === "/one-time-token/verify",
          handler: createAuthMiddleware(async (ctx) => {
            const fresh = ctx.context.newSession;
            if (policy === undefined || fresh === null || ctx.headers === undefined) return;
            if (isAPIError(ctx.context.returned)) return;
            const caller = await resolveTailscaleCaller({ headers: ctx.headers, policy });
            if (caller.kind !== "device") return;
            blocked.unblock(caller.node.nodeId);
            await ctx.context.internalAdapter.updateSession(fresh.session.token, {
              tailscaleNodeId: caller.node.nodeId,
              tailscaleDeviceName: caller.node.name,
            });
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
