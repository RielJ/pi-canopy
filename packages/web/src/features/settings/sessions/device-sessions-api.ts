import { requestJson } from "@/lib/api/request-json";
import { z } from "zod";

/**
 * better-auth 1.7.27 session routes, mounted under `/api/auth` like `features/auth/auth-api.ts`.
 * Cited from `node_modules/better-auth/dist/api/routes/session.mjs`:
 * - `GET /list-sessions` (`:350-372`, `freshSessionMiddleware`): the owner's sessions whose
 *   `expiresAt` is in the future, each run through `parseSessionOutput` (every session column,
 *   token included).
 * - `POST /revoke-session` (`:380-420`, `sensitiveSessionMiddleware`): body `{ token }`; deletes
 *   that session when it belongs to the caller; answers `{ status: true }`.
 * - `POST /revoke-other-sessions` (`:455-484`, `sensitiveSessionMiddleware`): no body; deletes
 *   every live session but the caller's; answers `{ status: true }`.
 * The current device comes from `GET /get-session` (`useSession` in `features/auth/session.ts`).
 */
const AUTH_BASE = "/api/auth";

/** The fields of a listed session the Devices section reads. Unknown fields are dropped. */
export const DeviceSessionSchema = z.object({
  id: z.string(),
  /** The session token: `revoke-session` takes it, not the id. Never shown or logged. */
  token: z.string(),
  createdAt: z.coerce.date(),
  /** Bumped by better-auth's rolling refresh, so it reads as "last active". */
  updatedAt: z.coerce.date(),
  expiresAt: z.coerce.date(),
  userAgent: z.string().nullish(),
  /** The Tailscale device name when the session came from Tailscale sign-in. */
  tailscaleDeviceName: z.string().nullish(),
  /** Whether the owner let this device open shells. The machine canopy runs on needs no permission. */
  shellAccess: z.boolean().nullish(),
});
export type DeviceSession = z.infer<typeof DeviceSessionSchema>;

const StatusSchema = z.object({ status: z.boolean() });

/** `GET /api/auth/list-sessions`. */
export function listDeviceSessions(signal?: AbortSignal): Promise<DeviceSession[]> {
  return requestJson({
    url: `${AUTH_BASE}/list-sessions`,
    method: "GET",
    schema: z.array(DeviceSessionSchema),
    signal,
  });
}

/** `POST /api/auth/revoke-session` with `{ token }`. */
export async function revokeDeviceSession(token: string): Promise<void> {
  await requestJson({
    url: `${AUTH_BASE}/revoke-session`,
    method: "POST",
    body: { token },
    schema: StatusSchema,
  });
}

/** `POST /api/auth/revoke-other-sessions`: signs out every device but this one. */
export async function revokeOtherDeviceSessions(): Promise<void> {
  await requestJson({
    url: `${AUTH_BASE}/revoke-other-sessions`,
    method: "POST",
    body: {},
    schema: StatusSchema,
  });
}
