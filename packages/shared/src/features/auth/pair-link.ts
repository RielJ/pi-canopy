import { z } from "zod";
import { RequestIdSchema } from "../api/request-id";

/**
 * Pairing OTT lifetime, in minutes: how long a pair link works. The server passes it to better-auth's
 * one-time-token plugin (`OneTimeTokenOptions.expiresIn`, `one-time-token/index.d.mts:14-18`).
 */
export const PAIRING_TOKEN_MINUTES = 5;

/**
 * How long the session behind a pairing link lives before it is used. It outlives its OTT
 * ({@link PAIRING_TOKEN_MINUTES}) by 5 minutes so a slow verify still finds it. A used link turns it
 * into a full-length session on its first `get-session`, so a session this short was never opened:
 * the web's Devices list hides it.
 */
export const PAIRING_SESSION_MS = (PAIRING_TOKEN_MINUTES + 5) * 60 * 1000;

/**
 * POST /pair-links body. The route reads nothing from it: `apiRoutes` gives every mutation a
 * `requestId`, and the web client adds one. Minting is not idempotent: each call is a new link.
 */
export const CreatePairLinkRequestSchema = z.object({ requestId: RequestIdSchema });
export type CreatePairLinkRequest = z.infer<typeof CreatePairLinkRequestSchema>;

/**
 * POST /pair-links response: a fresh single-use pairing link for the signed-in owner, to show as a
 * QR code. `url` is `<origin>/pair#ott=<token>`, a credential until used or expired: show it, never
 * log or store it. `expiresAt` is an ISO timestamp, {@link PAIRING_TOKEN_MINUTES} out. `reachable` is false when
 * the origin is loopback (`127.x`, `localhost`, `::1`), so another device cannot open the link
 * until `publicUrl` or `bind` is set. `localOrigin` is the origin the server itself listens on,
 * `http://<bind>:<port>` with the port it really listened on, whatever `publicUrl` says (a
 * `0.0.0.0` bind answers as `127.0.0.1`): the target for `tailscale serve --bg`. It is not the
 * link's origin, which behind a proxy is the proxy's.
 */
export const CreatePairLinkResponseSchema = z.object({
  url: z.url(),
  expiresAt: z.iso.datetime(),
  reachable: z.boolean(),
  localOrigin: z.url(),
});
export type CreatePairLinkResponse = z.infer<typeof CreatePairLinkResponseSchema>;
