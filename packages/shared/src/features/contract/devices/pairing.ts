import { z } from "zod";
import { CreatePairLinkResponseSchema } from "../../auth/pair-link";

/** The pair-device dialog's link. Same fields as before, renamed. */
export const PairLinkViewSchema = CreatePairLinkResponseSchema;
export type PairLinkView = z.infer<typeof PairLinkViewSchema>;

/** One signed-in device, as the Devices section lists it (moved from the web for MG-6). */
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
