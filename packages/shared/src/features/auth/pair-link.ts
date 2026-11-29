import { z } from "zod";
import { RequestIdSchema } from "../api/request-id";

/**
 * POST /pair-links body. The route reads nothing from it: `apiRoutes` gives every mutation a
 * `requestId`, and the web client adds one. Minting is not idempotent: each call is a new link.
 */
export const CreatePairLinkRequestSchema = z.object({ requestId: RequestIdSchema });
export type CreatePairLinkRequest = z.infer<typeof CreatePairLinkRequestSchema>;

/**
 * POST /pair-links response: a fresh single-use pairing link for the signed-in owner, to show as a
 * QR code. `url` is `<origin>/pair#ott=<token>`, a credential until used or expired: show it, never
 * log or store it. `expiresAt` is an ISO timestamp, about 5 minutes out. `reachable` is false when
 * the origin is loopback (`127.x`, `localhost`, `::1`), so another device cannot open the link
 * until `publicUrl` or `bind` is set.
 */
export const CreatePairLinkResponseSchema = z.object({
  url: z.url(),
  expiresAt: z.iso.datetime(),
  reachable: z.boolean(),
});
export type CreatePairLinkResponse = z.infer<typeof CreatePairLinkResponseSchema>;
