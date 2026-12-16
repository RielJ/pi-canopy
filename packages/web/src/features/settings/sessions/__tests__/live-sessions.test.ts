import { PAIRING_SESSION_MS } from "@pi-canopy/shared/contract/devices/pairing";
import { describe, expect, it } from "vitest";
import type { DeviceSession } from "../device-sessions-api";
import { liveDeviceRows } from "../live-sessions";

const NOW = Date.parse("2026-11-25T12:00:00Z");
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function session(
  id: string,
  { createdAgo, expiresIn }: { createdAgo: number; expiresIn: number },
): DeviceSession {
  return {
    id,
    token: `token-${id}`,
    createdAt: new Date(NOW - createdAgo),
    updatedAt: new Date(NOW - createdAgo),
    expiresAt: new Date(NOW + expiresIn),
    userAgent: null,
  };
}

const ids = (rows: ReturnType<typeof liveDeviceRows>) => rows.map((row) => row.session.id);

describe("liveDeviceRows", () => {
  it("drops the PAIRING_SESSION_MS session an unused pair link leaves, while it is still live", () => {
    const rows = liveDeviceRows({
      sessions: [
        session("phone", { createdAgo: DAY, expiresIn: 29 * DAY }),
        session("unused-link", {
          createdAgo: 2 * MINUTE,
          expiresIn: PAIRING_SESSION_MS - 2 * MINUTE,
        }),
        session("just-minted", { createdAgo: 0, expiresIn: PAIRING_SESSION_MS }),
      ],
      currentId: null,
      now: NOW,
    });
    expect(ids(rows)).toEqual(["phone"]);
  });

  it("keeps a session one second longer than a pairing session", () => {
    const rows = liveDeviceRows({
      sessions: [session("used-link", { createdAgo: 0, expiresIn: PAIRING_SESSION_MS + 1000 })],
      currentId: null,
      now: NOW,
    });
    expect(ids(rows)).toEqual(["used-link"]);
  });

  it("still drops expired sessions and puts this device first", () => {
    const rows = liveDeviceRows({
      sessions: [
        session("old-phone", { createdAgo: 31 * DAY, expiresIn: -DAY }),
        session("phone", { createdAgo: DAY, expiresIn: 29 * DAY }),
        session("mac", { createdAgo: 3 * DAY, expiresIn: 27 * DAY }),
      ],
      currentId: "mac",
      now: NOW,
    });
    expect(ids(rows)).toEqual(["mac", "phone"]);
    expect(rows[0]?.current).toBe(true);
  });
});
