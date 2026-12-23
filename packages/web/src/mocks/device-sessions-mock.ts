import type { ThisDevice } from "@pi-canopy/shared/devices/shell-access";
import { http, HttpResponse, type AnyHandler } from "msw";
import { z } from "zod";
import { mockContractRoute, mockError } from "./mock-route";

/** A better-auth session row as `GET /api/auth/list-sessions` returns it (dates as ISO strings). */
export interface MockDeviceSession {
  id: string;
  token: string;
  userId: string;
  createdAt: string;
  updatedAt: string;
  expiresAt: string;
  userAgent: string | null;
  ipAddress: string | null;
  /** Set by Tailscale sign-in: the device's Tailscale name. */
  tailscaleDeviceName?: string | null;
  shellAccess?: boolean;
}

export interface DeviceSessionsMockState {
  /** Every session of the owner, live or not; `list-sessions` drops expired ones like the server. */
  deviceSessions: MockDeviceSession[];
  /** Every `POST /api/auth/revoke-session` token and `revoke-other-sessions` call, in order. */
  deviceSessionRevokes: { route: "revoke-session" | "revoke-other-sessions"; token?: string }[];
  /** What `GET /api/devices/current` answers. Default: the browser on canopy's own machine. */
  thisDevice: ThisDevice;
  /** Open shells by session id. */
  shellsByDevice: Record<string, number>;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** The mock's current device: same id as `MOCK_SESSION` in `./handlers`. */
export const MOCK_CURRENT_SESSION_ID = "session-1";

export function defaultDeviceSessions(now = Date.now()): MockDeviceSession[] {
  const iso = (ms: number) => new Date(ms).toISOString();
  return [
    {
      id: MOCK_CURRENT_SESSION_ID,
      token: "token-session-1",
      userId: "owner",
      createdAt: iso(now - 3 * DAY_MS),
      updatedAt: iso(now - 60_000),
      expiresAt: iso(now + 27 * DAY_MS),
      userAgent:
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
      ipAddress: "127.0.0.1",
    },
    {
      id: "session-phone",
      token: "token-session-phone",
      userId: "owner",
      createdAt: iso(now - 10 * DAY_MS),
      updatedAt: iso(now - 2 * 60 * 60 * 1000),
      expiresAt: iso(now + 20 * DAY_MS),
      userAgent:
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
      ipAddress: "100.64.0.2",
      tailscaleDeviceName: "iphone",
    },
  ];
}

export function deviceSessionsMockState(sessions?: MockDeviceSession[]): DeviceSessionsMockState {
  return {
    deviceSessions: structuredClone(sessions ?? defaultDeviceSessions()),
    deviceSessionRevokes: [],
    thisDevice: { local: true, shells: true },
    shellsByDevice: {},
  };
}

const RevokeBodySchema = z.object({ token: z.string() });

/**
 * better-auth's session routes (`better-auth/dist/api/routes/session.mjs:350-484`). Signed-out
 * requests get better-auth's 401 body, not the `/api/*` `ApiError`.
 */
export function deviceSessionsHandlers({
  state,
  signedIn,
  wait,
}: {
  state: DeviceSessionsMockState;
  signedIn: () => boolean;
  wait: () => Promise<void>;
}): AnyHandler[] {
  const unauthorized = () =>
    HttpResponse.json({ code: "UNAUTHORIZED", message: "Unauthorized" }, { status: 401 });
  return [
    mockContractRoute("thisDevice", async () => {
      await wait();
      return state.thisDevice;
    }),
    mockContractRoute("shellsByDevice", () => ({ counts: state.shellsByDevice })),
    mockContractRoute("setDeviceShells", async ({ params, body }) => {
      await wait();
      if (!state.thisDevice.local) {
        return mockError({
          status: 403,
          code: "local_only",
          message: "Change shell access on the machine canopy runs on.",
        });
      }
      const session = state.deviceSessions.find((candidate) => candidate.id === params.id);
      if (session === undefined) {
        return mockError({
          status: 404,
          code: "not_found",
          message: "That device is no longer signed in.",
        });
      }
      session.shellAccess = body.allowed;
      return { ok: true };
    }),
    http.get("/api/auth/list-sessions", async () => {
      await wait();
      if (!signedIn()) return unauthorized();
      const now = Date.now();
      return HttpResponse.json(
        state.deviceSessions.filter((session) => Date.parse(session.expiresAt) > now),
      );
    }),
    http.post("/api/auth/revoke-session", async ({ request }) => {
      await wait();
      if (!signedIn()) return unauthorized();
      const body = RevokeBodySchema.safeParse(await request.json());
      if (!body.success) {
        return HttpResponse.json(
          { code: "VALIDATION_ERROR", message: "Invalid body" },
          { status: 400 },
        );
      }
      state.deviceSessionRevokes.push({ route: "revoke-session", token: body.data.token });
      state.deviceSessions = state.deviceSessions.filter(
        (session) => session.token !== body.data.token,
      );
      return HttpResponse.json({ status: true });
    }),
    http.post("/api/auth/revoke-other-sessions", async () => {
      await wait();
      if (!signedIn()) return unauthorized();
      state.deviceSessionRevokes.push({ route: "revoke-other-sessions" });
      state.deviceSessions = state.deviceSessions.filter(
        (session) => session.id === MOCK_CURRENT_SESSION_ID,
      );
      return HttpResponse.json({ status: true });
    }),
  ];
}
