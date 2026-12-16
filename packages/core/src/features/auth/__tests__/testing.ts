/** Test helpers for the auth feature: boot better-auth on a temp directory and pair a device. */
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pino } from "pino";
import { type OpenedAuth, openAuth } from "../create-auth";
import { ensureOwner, mintPairingLink } from "../owner";
import { loadOrCreateAuthSecret } from "../secret";

export const AUTH_TEST_ORIGIN = "http://127.0.0.1:7420";

/** Open `<dir>/auth.sqlite` with a secret under `<dir>/config`. The caller closes it. */
export async function bootTestAuth(dir: string): Promise<OpenedAuth> {
  const secret = await loadOrCreateAuthSecret({ path: join(dir, "config", "auth-secret") });
  return openAuth({
    path: join(dir, "auth.sqlite"),
    secret,
    baseURL: AUTH_TEST_ORIGIN,
    trustedOrigins: [AUTH_TEST_ORIGIN],
    log: pino({ level: "silent" }),
  });
}

/** The `ott` value from a pairing link's fragment. */
export function ottFrom(url: string): string {
  const hash = new URL(url).hash;
  const token = new URLSearchParams(hash.slice(1)).get("ott");
  if (token === null) throw new Error(`no ott in ${url}`);
  return token;
}

/** `POST /one-time-token/verify`, the way the web app's `/pair` page calls it. */
export function verifyPairingToken(auth: OpenedAuth["auth"], token: string): Promise<Response> {
  return auth.handler(
    new Request(`${AUTH_TEST_ORIGIN}/api/auth/one-time-token/verify`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: AUTH_TEST_ORIGIN },
      body: JSON.stringify({ token }),
    }),
  );
}

/** Pair a device: mint a link and verify it. `token` is the session token for `Authorization: Bearer`. */
export async function pairedSession(
  auth: OpenedAuth["auth"],
): Promise<{ token: string; res: Response }> {
  const owner = await ensureOwner(auth);
  const link = await mintPairingLink({ auth, owner, origin: AUTH_TEST_ORIGIN });
  const res = await verifyPairingToken(auth, ottFrom(link.url));
  const token = res.headers.get("set-auth-token");
  if (res.status !== 200 || token === null) throw new Error(`verify failed: ${res.status}`);
  return { token, res };
}

/** Run a read-only query against `<dir>/auth.sqlite` on its own connection. */
export function authRows(dir: string, sql: string): Record<string, unknown>[] {
  const db = new DatabaseSync(join(dir, "auth.sqlite"), { readOnly: true });
  try {
    return db.prepare(sql).all();
  } finally {
    db.close();
  }
}
