import type { DeviceSession } from "./device-sessions-api";

export type DeviceRow = {
  readonly session: DeviceSession;
  readonly current: boolean;
};

/**
 * The longest session an unused pairing link leaves: the server's `PAIRING_SESSION_MS`
 * (`server/src/features/auth/owner.ts`). Every mint creates one; a used link turns it into a
 * full-length session on its first `get-session`, so a row this short was never opened.
 */
export const PAIRING_SESSION_MS = 10 * 60_000;

/**
 * The rows the Devices section shows: sessions not yet expired at `now` that outlive a pairing
 * session, this device first, then the most recently active. `list-sessions` already drops
 * expired sessions on the server, but a cached list ages in the client. Each pairing link, used
 * or not, leaves a 10-minute session; an unused one is not a device and never shows.
 */
export function liveDeviceRows({
  sessions,
  currentId,
  now,
}: {
  sessions: readonly DeviceSession[];
  currentId: string | null;
  now: number;
}): DeviceRow[] {
  return sessions
    .filter(
      (session) =>
        session.expiresAt.getTime() > now &&
        session.expiresAt.getTime() - session.createdAt.getTime() > PAIRING_SESSION_MS,
    )
    .map((session) => ({ session, current: session.id === currentId }))
    .toSorted((a, b) => {
      if (a.current !== b.current) return a.current ? -1 : 1;
      return b.session.updatedAt.getTime() - a.session.updatedAt.getTime();
    });
}
