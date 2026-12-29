/** What the checks before a landing said, and which failures a lead chose to merge anyway. */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { Store } from "@/features/store/store";

export interface CheckRecords {
  /** The node's work may land; `alreadyFailing` are the commands that fail without it too. */
  passed(threadId: ThreadId, alreadyFailing: readonly string[]): void;
  /** The project's checks failed on the node's work; `commands` are the ones that did. */
  failed(threadId: ThreadId, commands: readonly string[]): void;
  /** The node's lead merges it although a check fails. */
  force(threadId: ThreadId, reason: string): void;
  /** Whether its lead chose that at `since` or later: an older choice was about other work. */
  isForced(threadId: ThreadId, since: number): boolean;
}

export function createCheckRecords({
  store,
  now = Date.now,
}: {
  store: Store;
  now?: () => number;
}): CheckRecords {
  const { db } = store;
  const insert = (
    threadId: ThreadId,
    result: "passed" | "failed" | "forced",
    detail: string,
  ): void => {
    db.prepare(
      "INSERT INTO landing_checks (thread_id, result, detail, created_at) VALUES (?, ?, ?, ?)",
    ).run(threadId, result, detail, now());
  };
  return {
    passed: (threadId, alreadyFailing) => insert(threadId, "passed", alreadyFailing.join("\n")),
    failed: (threadId, commands) => insert(threadId, "failed", commands.join("\n")),
    force: (threadId, reason) => insert(threadId, "forced", reason),
    isForced: (threadId, since) =>
      db
        .prepare(
          `SELECT 1 FROM landing_checks
           WHERE thread_id = ? AND result = 'forced' AND created_at >= ? LIMIT 1`,
        )
        .get(threadId, since) !== undefined,
  };
}
