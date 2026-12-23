/** The session a Terminal tab from before sessions became, for old links to the tab. */
import type { SessionOfTabResponse } from "@pi-canopy/shared/tree/saved-sessions";
import { z } from "zod";
import type { Store } from "@/features/store/store";
import type { ThreadRecords } from "../records/thread-records";

const Row = z.object({ thread_id: z.string().nullable() });

/** Undefined for an unknown tab, one that never became a session, and a deleted session. */
export function sessionOfTab({
  store,
  records,
  tabId,
}: {
  store: Store;
  records: Pick<ThreadRecords, "getThread">;
  tabId: string;
}): SessionOfTabResponse | undefined {
  const raw = store.db.prepare("SELECT thread_id FROM terminal_tabs WHERE id = ?").get(tabId);
  const threadId = raw === undefined ? null : Row.parse(raw).thread_id;
  const thread = threadId === null ? undefined : records.getThread(threadId);
  return thread === undefined ? undefined : { treeId: thread.treeId, threadId: thread.id };
}
