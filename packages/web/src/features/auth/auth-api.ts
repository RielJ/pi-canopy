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

const BetterAuthErrorSchema = z.object({
  code: z.string(),
  /** Only on a refused PIN. 0: try again now. */
  retryAfterSeconds: z.number().optional(),
});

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
  return (await readError(response))?.code === "TAILSCALE_DEVICE_SIGNED_OUT"
    ? { kind: "device-signed-out" }
    : { kind: "unavailable" };
}

async function readError(
  response: Response,
): Promise<z.infer<typeof BetterAuthErrorSchema> | null> {
  let json: unknown;
  try {
    json = await response.json();
  } catch {
    return null;
  }
  const body = BetterAuthErrorSchema.safeParse(json);
  return body.success ? body.data : null;
}

const PinStatusSchema = z.object({
  set: z.boolean(),
  /** Runs canopy's commands on this server's data: `<command> pin` sets the PIN. */
  command: z.string(),
});
export type PinStatus = z.infer<typeof PinStatusSchema>;

/**
 * `GET /api/auth/pin/status`. Null when this browser can't use a PIN, because it is not on the
 * machine canopy runs on, and on any failure: the pair screen still works.
 */
export async function getPinStatus(signal?: AbortSignal): Promise<PinStatus | null> {
  try {
    return await requestJson({
      url: `${AUTH_BASE}/pin/status`,
      method: "GET",
      schema: PinStatusSchema,
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return null;
  }
}

/** What `POST /api/auth/pin/sign-in` decided. */
export type PinSignInResult =
  /** Signed in; the session cookie is set. */
  | { readonly kind: "signed-in" }
  | { readonly kind: "wrong"; readonly retryAfterSeconds: number }
  /** Too many wrong tries: this one was not checked. */
  | { readonly kind: "locked"; readonly retryAfterSeconds: number };

/** Throws when canopy does not answer, or answers something else. */
export async function signInWithPin(pin: string): Promise<PinSignInResult> {
  const response = await fetch(`${AUTH_BASE}/pin/sign-in`, {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify({ pin }),
  });
  if (response.ok) return { kind: "signed-in" };
  const error = await readError(response);
  const retryAfterSeconds = error?.retryAfterSeconds ?? 0;
  if (error?.code === "PIN_WRONG") return { kind: "wrong", retryAfterSeconds };
  if (error?.code === "PIN_LOCKED") return { kind: "locked", retryAfterSeconds };
  throw new Error(`PIN sign-in failed with ${response.status}`);
}
