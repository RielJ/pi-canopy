import { z } from "zod";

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
