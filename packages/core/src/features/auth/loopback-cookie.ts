/**
 * Keeps a browser signed in at `http://127.0.0.1` when `publicUrl` is https. better-auth then names
 * its cookies `__Secure-…` and marks them `Secure`, and a browser may refuse those on plain http
 * (Safari does, even for loopback). So a loopback request gets the same cookies under their plain
 * names, and a plain one is read as if it were the `__Secure-` one.
 *
 * Reading does not check where the request came from: the value is signed with the auth secret
 * either way, and the preview proxy checks a cookie without its host.
 *
 * Hook API: better-auth 1.7.27 `dist/api/dispatch.mjs`. A before hook returns replacement request
 * headers, as the `bearer` plugin does; after hooks share one `responseHeaders`.
 */
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware } from "better-auth/api";
import {
  parseCookies,
  SECURE_COOKIE_PREFIX,
  setRequestCookie,
  stripSecureCookiePrefix,
} from "better-auth/cookies";
import { isLoopbackRequest } from "./shell-access/local-caller";

/** `__Secure-a=1; Path=/; Secure` → `a=1; Path=/`. */
function toPlainCookie(setCookie: string): string {
  return stripSecureCookiePrefix(setCookie).replace(/;\s*Secure(?=;|$)/i, "");
}

/** Goes after every plugin that reads or sets the session cookie. */
export function loopbackCookie() {
  return {
    id: "pi-canopy-loopback-cookie",
    hooks: {
      before: [
        {
          // A bearer token wins over a cookie, as it does without this plugin.
          matcher: (ctx) =>
            ctx.headers?.has("cookie") === true && !ctx.headers.has("authorization"),
          handler: createAuthMiddleware(async (ctx) => {
            const { name } = ctx.context.authCookies.sessionToken;
            const plain = stripSecureCookiePrefix(name);
            if (plain === name) return;
            const value = parseCookies(ctx.headers?.get("cookie") ?? "").get(plain);
            if (value === undefined) return;
            const headers = new Headers(ctx.headers);
            setRequestCookie(headers, name, value);
            return { context: { headers } };
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => ctx.headers !== undefined && isLoopbackRequest(ctx.headers),
          handler: createAuthMiddleware(async (ctx) => {
            const { responseHeaders } = ctx.context;
            const cookies = responseHeaders?.getSetCookie() ?? [];
            if (!cookies.some((cookie) => cookie.startsWith(SECURE_COOKIE_PREFIX))) return;
            responseHeaders?.delete("set-cookie");
            for (const cookie of cookies) {
              responseHeaders?.append("set-cookie", toPlainCookie(cookie));
            }
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin;
}
