import { z } from "zod";

/** One build waiting for a slot (spec §5.2, §6.6). */
export const BuildQueueItemSchema = z.object({
  threadId: z.string().min(1),
  enqueuedAt: z.number(),
  /** The idempotency key the build submission uses (§5.4). */
  requestId: z.string().min(1),
});
export type BuildQueueItem = z.infer<typeof BuildQueueItemSchema>;

/**
 * The session-scoped `canopy.buildQueue` document (§5.2). `items` are in queue order; a thread's
 * 1-based index is its `Queued #n` position (FR-12). A thread is queued at most once.
 */
export const BuildQueueDocSchema = z
  .object({ items: z.array(BuildQueueItemSchema) })
  .refine((doc) => new Set(doc.items.map((i) => i.threadId)).size === doc.items.length, {
    message: "a thread is queued at most once",
    path: ["items"],
  });
export type BuildQueueDoc = z.infer<typeof BuildQueueDocSchema>;
