/** The `pulls` table: whose results the user pulled into a node, and what the last pull sent. */
import { createHash } from "node:crypto";
import type { ThreadId } from "@pi-canopy/shared/keys";
import { z } from "zod";
import type { Store } from "@/features/store/store";

type Pair = { readonly targetId: ThreadId; readonly sourceId: ThreadId };

export interface PullRecords {
  /** The nodes pulled into this one, first pulled first. */
  pulledFrom(targetId: ThreadId): ThreadId[];
  /** Whether this request already pulled the source. */
  isRepeat(pull: Pair & { readonly requestId: string }): boolean;
  /** Whether the last pull of the source sent this same text. */
  hasText(pull: Pair & { readonly text: string }): boolean;
  save(pull: Pair & { readonly requestId: string; readonly text: string }): void;
}

const RowSchema = z.object({ request_id: z.string(), digest: z.string() });

const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex");

export function createPullRecords({
  store: { db },
  now = Date.now,
}: {
  store: Pick<Store, "db">;
  now?: () => number;
}): PullRecords {
  const last = ({ targetId, sourceId }: Pair) => {
    const row = db
      .prepare("SELECT request_id, digest FROM pulls WHERE target_id = ? AND source_id = ?")
      .get(targetId, sourceId);
    return row === undefined ? undefined : RowSchema.parse(row);
  };
  return {
    pulledFrom: (targetId) =>
      db
        .prepare("SELECT source_id FROM pulls WHERE target_id = ? ORDER BY created_at, rowid")
        .all(targetId)
        .map((row) => z.string().parse(row["source_id"])),
    isRepeat: (pull) => last(pull)?.request_id === pull.requestId,
    hasText: (pull) => last(pull)?.digest === digestOf(pull.text),
    save({ targetId, sourceId, requestId, text }) {
      db.prepare(
        `INSERT INTO pulls (target_id, source_id, request_id, digest, created_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (target_id, source_id) DO UPDATE SET
           request_id = excluded.request_id, digest = excluded.digest`,
      ).run(targetId, sourceId, requestId, digestOf(text), now());
    },
  };
}
