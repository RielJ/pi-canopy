/**
 * A write that answers `{ ok: true }` and is safe to repeat: the same `requestId` on the same
 * route and thread does the work once. A repeat that comes while the first still runs waits for it.
 * A write that failed is not remembered, so the user can try again.
 *
 * The reply is saved after the work, so after a crash between the two a repeat does the work again.
 * Work that cannot be repeated calls `saveReply` in the transaction that commits it.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import { type AckResponse, AckResponseSchema } from "@pi-canopy/shared/route";
import type { RequestReplays } from "./request-replays";

export type AckOnce = (args: {
  readonly route: string;
  readonly threadId: ThreadId;
  readonly requestId: string;
  readonly work: (saveReply: () => void) => void | Promise<void>;
}) => Promise<AckResponse>;

export function createAckOnce({ replays }: { replays: RequestReplays }): AckOnce {
  const running = new Map<string, Promise<AckResponse>>();
  return ({ route: name, threadId, requestId, work }) => {
    const route = `${name}:${threadId}`;
    const key = `${route}:${requestId}`;
    const current = running.get(key);
    if (current !== undefined) return current;
    const run = async (): Promise<AckResponse> => {
      const saved = replays.find({ route, requestId, schema: AckResponseSchema });
      if (saved !== undefined) return saved;
      const response: AckResponse = { ok: true };
      const saveReply = () => replays.save({ route, requestId, response });
      await work(saveReply);
      saveReply();
      return response;
    };
    const next = run().finally(() => running.delete(key));
    running.set(key, next);
    return next;
  };
}
