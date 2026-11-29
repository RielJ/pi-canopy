import type { DeviceSession } from "./device-sessions-api";

export type DeviceRow = {
  readonly session: DeviceSession;
  readonly current: boolean;
};

/**
 * The rows the Devices section shows: sessions not yet expired at `now`, this device first, then
 * the most recently active. `list-sessions` already drops expired sessions on the server, but a
 * cached list ages in the client; an unused pairing link leaves a 10-minute session that must
 * disappear once it lapses.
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
    .filter((session) => session.expiresAt.getTime() > now)
    .map((session) => ({ session, current: session.id === currentId }))
    .toSorted((a, b) => {
      if (a.current !== b.current) return a.current ? -1 : 1;
      return b.session.updatedAt.getTime() - a.session.updatedAt.getTime();
    });
}
