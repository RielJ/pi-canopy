/**
 * Pull summary (W10.2): add a Done thread's summary to another thread of the same root as one
 * `canopy.pulled_summary` entry, without starting a run.
 *
 * - The entry is a `write` submission with a user message, so the next run's context contains the
 *   summary. A busy conversation queues it in `pi.inbox` until the next boundary, so it never lands
 *   between a tool call and its result (`dist/harness/types.d.ts:861-864`).
 * - The target's `ThreadDoc.pulledFrom` gains the source id in the same commit. A pull whose
 *   source is already listed changes nothing, so it is idempotent per source, also with a new
 *   `requestId`.
 * - `pullInTx` is shared with the fork group pull (W10.5, slice F).
 */
import type { Context } from "@earendil-works/chord/context";
import type { Harness, SubmissionDraft, Tx } from "@earendil-works/pi-durable";
import {
  PULLED_SUMMARY_ENTRY_KIND,
  type PulledSummaryEntryData,
} from "@pi-canopy/shared/threads/transcript-entries";
import type { KnownThread, LifecycleOutcome, ParentHandle } from "./lifecycle";
import type { ThreadProjection } from "../views/projection";
import { ThreadDocs } from "../thread-docs";

export type PullResult =
  | LifecycleOutcome
  | { readonly kind: "not_found"; readonly message: string };

/** The model text of a pulled summary. */
export function pulledSummaryText(data: PulledSummaryEntryData): string {
  return `[Pulled summary] The summary of the finished thread "${data.title}":\n\n${data.summary}`;
}

/** Why `source` cannot be pulled into `target`; null when it can. */
export function pullBlocker(target: KnownThread, source: KnownThread): string | null {
  if (source.id === target.id) return "A thread cannot pull its own summary";
  if (source.doc.rootId !== target.doc.rootId) return "The source thread is in another root";
  if (source.doc.lifecycle !== "completed") return "The source thread is not Done";
  if (source.doc.summary === null) return "The source thread has no summary";
  return null;
}

/**
 * Append one pulled-summary entry per source not in `target`'s `pulledFrom` yet, and list it
 * there. The caller checked each source with {@link pullBlocker}. Returns the ids it pulled.
 */
export async function pullInTx(
  tx: Tx,
  input: {
    target: KnownThread;
    conversation: ParentHandle;
    sources: readonly KnownThread[];
    now: number;
  },
): Promise<string[]> {
  const row = await tx.doc(ThreadDocs, input.target.id, input.target.doc);
  const pulled: string[] = [];
  for (const source of input.sources) {
    const summary = source.doc.summary;
    if (summary === null || row.pulledFrom?.includes(source.id) === true) continue;
    const data: PulledSummaryEntryData = {
      fromThreadId: source.id,
      title: source.doc.title,
      summary,
    };
    await input.conversation.submit(tx, {
      type: "write",
      entry: {
        kind: PULLED_SUMMARY_ENTRY_KIND,
        model: [{ role: "user", content: pulledSummaryText(data), timestamp: input.now }],
        data,
      },
    } satisfies SubmissionDraft);
    row.pulledFrom = [...(row.pulledFrom ?? []), source.id];
    pulled.push(source.id);
  }
  return pulled;
}

export type PullService = {
  pull(input: { threadId: string; fromThreadId: string }): Promise<PullResult>;
  /**
   * "Pull N completed now" (W10.5): pull every Done branch of `groupId` the parent has not pulled
   * yet into the parent. The rows are read in the commit, so a branch reopened meanwhile is skipped.
   * Idempotent: a repeat pulls nothing.
   */
  pullGroup(input: { groupId: string }): Promise<PullResult>;
};

export function createPullService({
  harness,
  projection,
  context,
  now = Date.now,
}: {
  harness: Harness;
  projection: ThreadProjection;
  context: Context;
  now?: () => number;
}): PullService {
  function live(id: string): KnownThread | undefined {
    const thread = projection.thread(id);
    return thread === undefined || thread.doc.deletedAt !== undefined ? undefined : thread;
  }

  return {
    async pull({ threadId, fromThreadId }) {
      const target = live(threadId);
      if (target === undefined) return { kind: "not_found", message: "No such thread" };
      const source = live(fromThreadId);
      if (source === undefined) return { kind: "not_found", message: "No such source thread" };
      // A retry succeeds even if the source changed since (a reopened branch, W10.5).
      if (target.doc.pulledFrom?.includes(source.id) === true) return { kind: "unchanged" };
      const blocker = pullBlocker(target, source);
      if (blocker !== null) return { kind: "conflict", message: blocker };
      const conversation = await harness.conversation(target.conversationId, context);
      if (conversation === undefined) return { kind: "not_found", message: "No such thread" };
      const pulled = await harness.commit(
        (tx) => pullInTx(tx, { target, conversation, sources: [source], now: now() }),
        context,
      );
      return pulled.length === 0 ? { kind: "unchanged" } : { kind: "changed" };
    },

    async pullGroup({ groupId }) {
      const located = projection.forkGroup(groupId);
      const target = located === undefined ? undefined : live(located.parentId);
      if (located === undefined || target === undefined) {
        return { kind: "not_found", message: "No such fork group" };
      }
      const conversation = await harness.conversation(target.conversationId, context);
      if (conversation === undefined) return { kind: "not_found", message: "No such fork group" };
      const pulled = await harness.commit(async (tx) => {
        const sources: KnownThread[] = [];
        for (const id of located.group.branchIds) {
          const branch = live(id);
          if (branch === undefined) continue;
          const doc = await tx.doc(ThreadDocs, id, branch.doc);
          const source = { ...branch, doc };
          if (doc.deletedAt === undefined && pullBlocker(target, source) === null) {
            sources.push(source);
          }
        }
        return pullInTx(tx, { target, conversation, sources, now: now() });
      }, context);
      return pulled.length === 0 ? { kind: "unchanged" } : { kind: "changed" };
    },
  };
}
