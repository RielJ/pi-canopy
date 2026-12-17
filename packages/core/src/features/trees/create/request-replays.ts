/**
 * Replay of a write by its `requestId`, keyed per route: the same id on another route is a new
 * request. The saved response is parsed with the route's response schema on the way out, so a
 * replay never trusts the stored JSON's shape.
 */
import type { z } from "zod";
import type { Store } from "@/features/store/store";

export interface RequestReplays {
  find<S extends z.ZodType>(args: {
    readonly route: string;
    readonly requestId: string;
    readonly schema: S;
  }): z.output<S> | undefined;
  save(args: {
    readonly route: string;
    readonly requestId: string;
    readonly response: unknown;
  }): void;
}

export function createRequestReplays({
  store,
  now = Date.now,
}: {
  store: Store;
  now?: () => number;
}): RequestReplays {
  return {
    find({ route, requestId, schema }) {
      const row = store.db
        .prepare("SELECT response FROM request_replays WHERE route = ? AND request_id = ?")
        .get(route, requestId);
      if (row === undefined) return undefined;
      const text = row["response"];
      if (typeof text !== "string") throw new Error(`replay ${route}/${requestId} has no response`);
      const parsed: unknown = JSON.parse(text);
      return schema.parse(parsed);
    },
    save({ route, requestId, response }) {
      store.db
        .prepare(
          `INSERT INTO request_replays (route, request_id, response, created_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (route, request_id) DO NOTHING`,
        )
        .run(route, requestId, JSON.stringify(response), now());
    },
  };
}
