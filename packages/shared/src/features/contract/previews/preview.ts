import { z } from "zod";
import {
  PreviewCommandSchema,
  PreviewViewSchema as LegacyPreviewViewSchema,
} from "../../previews/preview";

/** A running preview, without `lastRequestAt` (0 reads). Deferred (P2). */
export const PreviewViewSchema = LegacyPreviewViewSchema.omit({ lastRequestAt: true });
export type PreviewView = z.infer<typeof PreviewViewSchema>;

/** `GET /threads/:id/previews`. */
export const ThreadPreviewsResponseSchema = z.object({
  entries: z.array(PreviewCommandSchema),
  previews: z.array(PreviewViewSchema),
  available: z.boolean(),
});
export type ThreadPreviewsResponse = z.infer<typeof ThreadPreviewsResponseSchema>;
