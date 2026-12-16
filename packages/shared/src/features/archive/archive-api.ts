/**
 * Old Durable trees, archived read-only (option1-rewrite.md S45). `GET /archive/roots` names them so
 * the web shows the tree as read-only: a badge in the list, and a banner where the composer was.
 */
import { z } from "zod";

export const ArchivedRootSchema = z.object({
  rootId: z.string().min(1),
  projectId: z.string().min(1).optional(),
  title: z.string(),
  /** When the tree was copied into the archive (epoch ms). */
  exportedAt: z.number().int(),
});
export type ArchivedRoot = z.infer<typeof ArchivedRootSchema>;

export const ArchivedRootsResponseSchema = z.object({ roots: z.array(ArchivedRootSchema) });
export type ArchivedRootsResponse = z.infer<typeof ArchivedRootsResponseSchema>;
