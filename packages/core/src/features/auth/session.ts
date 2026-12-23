/**
 * Session checks for everything under `/api/*` except better-auth's own routes, and for the WS
 * upgrade. A session comes from the httpOnly cookie or, through the `bearer` plugin, from
 * `Authorization: Bearer <session token>`.
 */
import { createMiddleware } from "hono/factory";
import type { CanopyAuth } from "./create-auth";
import { recordUserAgent } from "./owner";

export type AuthSession = NonNullable<Awaited<ReturnType<CanopyAuth["api"]["getSession"]>>>;

/** Hono variables the session middleware sets. */
export type SessionVariables = { readonly session: AuthSession };

/**
 * The session for these request headers, or null. Runs better-auth's `getSession`, so a valid
 * session is refreshed on the way (`dist/api/routes/session.mjs:180-210`); `setCookie` carries the
 * refreshed cookie, if any, for the caller to send back.
 */
export async function getSessionFromRequest({
  auth,
  headers,
}: {
  auth: CanopyAuth;
  headers: Headers;
}): Promise<{ session: AuthSession | null; setCookie: readonly string[] }> {
  const result = await auth.api.getSession({ headers, returnHeaders: true });
  return { session: result.response, setCookie: result.headers.getSetCookie() };
}

/**
 * 401s a request with no valid session; otherwise sets `c.var.session`. A device's first request
 * also records its browser ({@link recordUserAgent}).
 */
export function requireSession({
  auth,
  onUnauthorized,
}: {
  auth: CanopyAuth;
  onUnauthorized: () => Response;
}) {
  return createMiddleware<{ Variables: SessionVariables }>(async (c, next) => {
    const { session, setCookie } = await getSessionFromRequest({
      auth,
      headers: c.req.raw.headers,
    });
    if (session === null) return onUnauthorized();
    const userAgent = c.req.header("user-agent");
    if (!session.session.userAgent && userAgent) {
      await recordUserAgent({ auth, session: session.session, userAgent });
    }
    c.set("session", session);
    await next();
    for (const cookie of setCookie) c.res.headers.append("set-cookie", cookie);
  });
}
