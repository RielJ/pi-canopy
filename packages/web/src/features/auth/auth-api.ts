import { requestJson } from "@/lib/api/request-json";
import { z } from "zod";

/** better-auth is mounted at `/api/auth/*` on the same origin (spec §8). */
const AUTH_BASE = "/api/auth";

/** The fields of a better-auth session the web app reads. Unknown fields are dropped. */
export const SessionSchema = z.object({
  session: z.object({ id: z.string(), userId: z.string(), expiresAt: z.coerce.date() }),
  user: z.object({ id: z.string() }),
});
export type Session = z.infer<typeof SessionSchema>;

/** `GET /api/auth/get-session`: the cookie's session, or null when this device is not paired. */
export function getSession(signal?: AbortSignal): Promise<Session | null> {
  return requestJson({
    url: `${AUTH_BASE}/get-session`,
    method: "GET",
    schema: SessionSchema.nullable(),
    signal,
  });
}

/**
 * `POST /api/auth/one-time-token/verify` (better-auth `one-time-token` plugin). Consumes the
 * token and sets the httpOnly session cookie. The token is never stored on the client.
 */
export function verifyOneTimeToken(token: string): Promise<Session> {
  return requestJson({
    url: `${AUTH_BASE}/one-time-token/verify`,
    method: "POST",
    body: { token },
    schema: SessionSchema,
  });
}

/** Reads `ott` from a `#ott=<token>` fragment. */
export function readOneTimeToken(hash: string): string | null {
  const token = new URLSearchParams(hash.replace(/^#/, "")).get("ott");
  return token && token.length > 0 ? token : null;
}
