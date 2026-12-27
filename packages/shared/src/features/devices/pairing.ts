import { z } from "zod";

/** Pairing one-time-token lifetime, in minutes: how long a pair link works. */
export const PAIRING_TOKEN_MINUTES = 5;

/**
 * How long the session behind a pairing link lives before it is used. It outlives its token
 * ({@link PAIRING_TOKEN_MINUTES}) by 5 minutes so a slow verify still finds it. A used link turns
 * it into a full-length session on its first `get-session`, so a session this short was never
 * opened: the Devices list hides it.
 */
export const PAIRING_SESSION_MS = (PAIRING_TOKEN_MINUTES + 5) * 60 * 1000;

/**
 * The pair-device dialog's link: a fresh single-use pairing link for the signed-in owner, to show
 * as a QR code. `url` is a credential until used or expired: show it, never log or store it.
 */
export const PairLinkViewSchema = z.object({
  url: z.url(),
  /** ISO timestamp. */
  expiresAt: z.iso.datetime(),
  /**
   * False when the origin is loopback, so another device cannot open the link until the server's
   * public URL or bind address is set.
   */
  reachable: z.boolean(),
  /** The origin the server itself listens on: the target for `tailscale serve --bg`. */
  localOrigin: z.url(),
});
export type PairLinkView = z.infer<typeof PairLinkViewSchema>;

/**
 * What answered at the pairing link's origin when the server asked from its own machine. It says
 * nothing about the phone's network: a Tailscale address can answer here and not there.
 */
export const PairAddressResultSchema = z.enum(["this_server", "other_server", "no_answer"]);
export type PairAddressResult = z.infer<typeof PairAddressResultSchema>;

export const PairAddressCheckSchema = z.object({
  /** The pairing link's origin, without the link. */
  origin: z.url(),
  result: PairAddressResultSchema,
});
export type PairAddressCheck = z.infer<typeof PairAddressCheckSchema>;

/** One signed-in device, as the Devices section lists it. */
export const DeviceSessionSchema = z.object({
  id: z.string(),
  /** The session token: revoking takes it, not the id. Never shown or logged. */
  token: z.string(),
  createdAt: z.coerce.date(),
  /** Bumped by the rolling refresh, so it reads as "last active". */
  updatedAt: z.coerce.date(),
  expiresAt: z.coerce.date(),
  userAgent: z.string().nullish(),
  /** The Tailscale device name when the session came from Tailscale sign-in. */
  tailscaleDeviceName: z.string().nullish(),
});
export type DeviceSession = z.infer<typeof DeviceSessionSchema>;
