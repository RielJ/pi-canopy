import type { z } from "zod";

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
