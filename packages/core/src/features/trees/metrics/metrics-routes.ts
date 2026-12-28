/** `GET /roots/:id/metrics`. Reads the saved transcripts and opens no session. */
import type { TreeId } from "@pi-canopy/shared/keys";
import { contractRoutes } from "@pi-canopy/shared/routes";
import type { Hono } from "hono";
import type { ApiEnv } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { TranscriptEntry } from "@/features/harness/port/transcript";
import { notFound } from "../cards/answer-card";
import type { CardStore } from "../cards/card-store";
import type { SentMessages } from "../messages/sent-messages";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { TreeCounts } from "./tree-counts";
import { treeMetrics } from "./tree-metrics";

export function registerMetricsRoutes({
  api,
  records,
  cards,
  sent,
  countsOf,
  readTranscript,
}: {
  api: Hono<ApiEnv>;
  records: Pick<ThreadRecords, "getTree" | "listThreads">;
  cards: Pick<CardStore, "list">;
  sent: Pick<SentMessages, "canopyRequests">;
  countsOf: (treeId: TreeId) => TreeCounts;
  readTranscript: (thread: ThreadRecord) => Promise<readonly TranscriptEntry[]>;
}): void {
  registerRoute<typeof contractRoutes.treeMetrics, ApiEnv>(
    api,
    contractRoutes.treeMetrics,
    async ({ params: { id } }) => {
      const tree = records.getTree(id);
      if (tree === undefined) throw notFound(`No tree ${id}`);
      // Archived and dropped nodes too: their work was paid for.
      const threads = records.listThreads({ treeId: id, archived: true });
      const read = await Promise.all(
        threads.map(async (thread) => ({ thread, entries: await readTranscript(thread) })),
      );
      const entriesOf = new Map(read.map(({ thread, entries }) => [thread.id, entries]));
      return treeMetrics({
        rootId: tree.id,
        title: tree.title,
        threads: read.map(({ thread, entries }) => ({
          entries,
          parentEntries: thread.parentId === null ? [] : (entriesOf.get(thread.parentId) ?? []),
          canopyRequests: sent.canopyRequests(thread.id),
        })),
        cards: cards.list({ treeId: id }),
        counts: countsOf(id),
      });
    },
  );
}
