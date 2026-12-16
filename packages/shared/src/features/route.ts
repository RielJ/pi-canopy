import { z } from "zod";
import { ProjectIdSchema, ThreadIdSchema } from "./keys";

/**
 * The client's id for one write. A retry of the same action sends the same id, so the server
 * runs it once.
 */
export const RequestIdSchema = z.string().min(1).max(200).brand<"RequestId">();
export type RequestId = z.infer<typeof RequestIdSchema>;

/** `:id` of a `/threads/:id/…` route. */
export const ThreadParamsSchema = z.object({ id: ThreadIdSchema });
export type ThreadParams = z.infer<typeof ThreadParamsSchema>;

/** `:id` of a `/projects/:id/…` route. */
export const ProjectParamsSchema = z.object({ id: ProjectIdSchema });
export type ProjectParams = z.infer<typeof ProjectParamsSchema>;

/** The answer to a write whose effect arrives over sync. */
export const AckResponseSchema = z.object({ ok: z.literal(true) });
export type AckResponse = z.infer<typeof AckResponseSchema>;

/** Body of a write that carries nothing but its request id. */
export const RequestOnlySchema = z.object({ requestId: RequestIdSchema });
export type RequestOnly = z.infer<typeof RequestOnlySchema>;

/** Shape of one route. Mutating methods must declare a body that carries a `requestId`. */
export type ContractRoute =
  | {
      method: "GET";
      /** Relative to `/api`. */
      path: string;
      params?: z.ZodType;
      query?: z.ZodType;
      response: z.ZodType;
      /** Designed and schematized, not built yet: the server answers "not built yet". */
      deferred?: true;
    }
  | {
      method: "POST" | "PUT" | "PATCH" | "DELETE";
      path: string;
      params?: z.ZodType;
      body: z.ZodType<{ requestId: unknown }>;
      response: z.ZodType;
      deferred?: true;
    };
