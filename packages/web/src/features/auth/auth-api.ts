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

/** What `POST /api/auth/tailscale/sign-in` decided for this device. */
export type TailscaleSignInResult =
  /** Signed in; the session cookie is set. */
  | { readonly kind: "signed-in" }
  /** A tailnet device whose session was revoked or signed out: it must pair again. */
  | { readonly kind: "device-signed-out" }
  /** Off, refused, or not opened through `tailscale serve`: pair with a link. */
  | { readonly kind: "unavailable" };

const BetterAuthErrorSchema = z.object({ code: z.string() });

/**
 * `POST /api/auth/tailscale/sign-in`: sign in without a pairing link when this device opened
 * pi-canopy through `tailscale serve` as the owner's tailnet login. better-auth answers errors as
 * `{ message, code }`, not the app's error shape, so this reads the code itself. Any failure, network
 * included, is `unavailable`: the pair screen still works.
 */
export async function signInWithTailscale(signal?: AbortSignal): Promise<TailscaleSignInResult> {
  let response: Response;
  try {
    response = await fetch(`${AUTH_BASE}/tailscale/sign-in`, {
      method: "POST",
      headers: { Accept: "application/json" },
      credentials: "same-origin",
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return { kind: "unavailable" };
  }
  if (response.ok) return { kind: "signed-in" };
  return (await errorCode(response)) === "TAILSCALE_DEVICE_SIGNED_OUT"
    ? { kind: "device-signed-out" }
    : { kind: "unavailable" };
}

async function errorCode(response: Response): Promise<string | null> {
  let json: unknown;
  try {
    json = await response.json();
  } catch {
    return null;
  }
  const body = BetterAuthErrorSchema.safeParse(json);
  return body.success ? body.data.code : null;
}
