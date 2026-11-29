/**
 * The only file that touches better-auth's `$context.internalAdapter`. Pinned to better-auth 1.7.27
 * (exact in package.json); re-check every line cited here before bumping it.
 *
 * Why it is needed: pi-canopy disables sign-up, email/password and social login (spec §8), so no
 * public better-auth route can create the owner user or a session for them. And the
 * `one-time-token` plugin cannot mint a token without an existing session: `GET
 * /one-time-token/generate` runs `sessionMiddleware` (`dist/plugins/one-time-token/index.mjs:50-53`),
 * stores that session's token as the OTT value (`:20-30`), and `POST /one-time-token/verify` hands
 * back that same session (`:76-88`). So each pairing link needs its own fresh session first.
 *
 * Internal API used (typed on `Auth.$context`, `dist/types/auth.d.mts:16`):
 * - `internalAdapter.findUserByEmail` — `@better-auth/core/dist/types/context.d.mts:134`.
 * - `internalAdapter.createUser` — `context.d.mts:72`.
 * - `internalAdapter.createSession(userId, dontRememberMe, override, overrideAll)` — `context.d.mts:88`.
 *   `overrideAll` must be true: without it `createSession` overwrites `override.expiresAt` with the
 *   default expiry (`dist/db/internal-adapter.mjs:296-308`).
 * - `internalAdapter.listSessions(userId, { onlyActiveSessions })` — `context.d.mts:79`. With no
 *   secondary storage it reads the `session` table (`dist/db/internal-adapter.mjs:234-244`).
 * - `internalAdapter.deleteUserSessions(userId)` — `context.d.mts:121`. With no secondary storage it
 *   deletes every `session` row of the user (`dist/db/internal-adapter.mjs:534-541`). The public
 *   `revokeSessions` route needs a session of its own, which the CLI does not have.
 *
 * A pairing session starts short ({@link PAIRING_SESSION_MS}). An unused link's session expires
 * with it. A used one becomes a full-length session on the first `getSession` after verify:
 * better-auth refreshes any session whose `expiresAt - expiresIn + updateAge <= now`
 * (`dist/api/routes/session.mjs:180-210`), which a 10-minute session always meets.
 */
import type { CanopyAuth } from "./create-auth";
import { PAIRING_TOKEN_MINUTES } from "./create-auth";

/** The owner's id in `auth.sqlite`. */
export type OwnerId = string & { readonly __brand: "OwnerId" };

/** Fixed, never mailed: email login is disabled, so this is only a lookup key. */
export const OWNER_EMAIL = "owner@pi-canopy.local";

/** A pairing session outlives its OTT by 5 minutes so a slow verify still finds it. */
export const PAIRING_SESSION_MS = (PAIRING_TOKEN_MINUTES + 5) * 60 * 1000;

/** True for a non-empty id. Only ids better-auth returned for the owner row are passed in. */
function isOwnerId(id: string): id is OwnerId {
  return id.length > 0;
}

function asOwnerId(id: string): OwnerId {
  if (!isOwnerId(id)) throw new Error("better-auth returned an owner with an empty id");
  return id;
}

/** Create the owner user on first boot; return the existing one on later boots. */
export async function ensureOwner(auth: CanopyAuth): Promise<OwnerId> {
  const { internalAdapter } = await auth.$context;
  const existing = await internalAdapter.findUserByEmail(OWNER_EMAIL);
  if (existing !== null) return asOwnerId(existing.user.id);
  const created = await internalAdapter.createUser(
    { email: OWNER_EMAIL, name: "Owner", emailVerified: true },
    { method: "pi-canopy-owner" },
  );
  return asOwnerId(created.id);
}

/**
 * Sign out every device: delete all of the owner's sessions, including unused pairing sessions
 * (their links stop working too). Returns how many unexpired sessions there were. Every `/api`
 * request reads the session row (no cookie cache), so the next one with a deleted session gets 401,
 * and an open WebSocket is closed at its next heartbeat. Creates no owner when there is none.
 */
export async function revokeAllOwnerSessions(auth: CanopyAuth): Promise<number> {
  const { internalAdapter } = await auth.$context;
  const owner = await internalAdapter.findUserByEmail(OWNER_EMAIL);
  if (owner === null) return 0;
  const userId = owner.user.id;
  const active = await internalAdapter.listSessions(userId, { onlyActiveSessions: true });
  await internalAdapter.deleteUserSessions(userId);
  return active.length;
}

export type PairingLink = {
  /** `<origin>/pair#ott=<token>`. Print it once; it is a credential until used or expired. */
  readonly url: string;
  /** When the OTT stops working. */
  readonly expiresAt: Date;
};

/**
 * Create a short pairing session for the owner and a single-use OTT for it.
 * `origin` is where the web app is served, e.g. `http://127.0.0.1:7420`.
 */
export async function mintPairingLink({
  auth,
  owner,
  origin,
  now = Date.now,
}: {
  auth: CanopyAuth;
  owner: OwnerId;
  origin: string;
  now?: () => number;
}): Promise<PairingLink> {
  const { internalAdapter } = await auth.$context;
  const session = await internalAdapter.createSession(
    owner,
    false,
    { expiresAt: new Date(now() + PAIRING_SESSION_MS) },
    true,
  );
  // A server call (no `request`) passes `disableClientRequest`. `disableRefresh` stops
  // `sessionMiddleware` from extending the pairing session to full length while minting
  // (`dist/api/routes/session.mjs:249-262`, `:183`).
  const { token } = await auth.api.generateOneTimeToken({
    headers: new Headers({ authorization: `Bearer ${session.token}` }),
    query: { disableRefresh: true },
  });
  const url = new URL("/pair", origin);
  url.hash = `ott=${encodeURIComponent(token)}`;
  return {
    url: url.toString(),
    expiresAt: new Date(now() + PAIRING_TOKEN_MINUTES * 60 * 1000),
  };
}
