import { z } from "zod";

/**
 * Client-generated idempotency key carried by every mutating request (spec §5.4). The server
 * passes it to pi-durable `submit` or uses it as an idempotency key, so a retry has no extra
 * effect. Clients generate one with `crypto.randomUUID()`; the brand comes only from parsing.
 */
export const RequestIdSchema = z.string().min(1).max(200).brand<"RequestId">();
export type RequestId = z.infer<typeof RequestIdSchema>;
