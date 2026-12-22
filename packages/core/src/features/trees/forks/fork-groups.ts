/**
 * The fork group card of a node: the forks the user made of it, as its transcript shows them. A
 * node has one group (`forkGroupId`), which Pull and Cancel fork act on.
 *
 * The buttons follow the same checks the routes run. Nothing here opens a session: a done fork's
 * folder would come back.
 */
import type { ForkBranchView, ForkGroupView } from "@pi-canopy/shared/cards/fork-group";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { TranscriptEntry } from "@/features/harness/port/transcript";
import { isOpen } from "../children/child-state";
import { busyRefusal, checkComplete } from "../finish/complete-node";
import { lastSummary } from "../finish/node-summary";
import { checkReopen } from "../finish/reopen-node";
import type { PullRecords } from "../pulls/pull-records";
import type { ReadModel } from "../read-model/read-model";
import { forkGroupId } from "../read-model/views";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";

export interface ForkGroups {
  /** The node's fork groups, for its card. Empty when the user never forked it. */
  of(threadId: ThreadId): Promise<ForkGroupView[]>;
}

/** An archived fork is put away: it does not keep the card open. */
const isSettled = (fork: ThreadRecord): boolean => fork.archived || !isOpen(fork);

function stateOf(forks: readonly ThreadRecord[]): ForkGroupView["state"] {
  if (!forks.every(isSettled)) return "open";
  return forks.every(({ lifecycle }) => lifecycle === "dropped") ? "cancelled" : "settled";
}

export function createForkGroups({
  records,
  readModel,
  pulls,
  outbox,
  readTranscript,
}: {
  records: ThreadRecords;
  readModel: Pick<ReadModel, "chat" | "activity">;
  pulls: Pick<PullRecords, "pulledFrom">;
  outbox: Pick<NodeOutbox, "isPending">;
  /** Opens no session. */
  readTranscript: (thread: ThreadRecord) => Promise<readonly TranscriptEntry[]>;
}): ForkGroups {
  /** The summary of each done fork, and the work it was read after. A transcript is long. */
  const summaries = new Map<ThreadId, { readonly after: string; readonly text: string }>();
  /** The rows found for forks from before `forkAnchor`. */
  const olderAnchors = new Map<ThreadId, string>();

  async function summaryOf(fork: ThreadRecord): Promise<string | undefined> {
    const after = JSON.stringify([fork.sessionId, fork.messageCount, fork.lastTurn]);
    const known = summaries.get(fork.id);
    if (known?.after === after) return known.text;
    const text = lastSummary(await readTranscript(fork));
    if (text !== undefined) summaries.set(fork.id, { after, text });
    return text;
  }

  /**
   * The row the group sits at: the one its newest fork was made at. A fork from before that was
   * kept sits at the last row the node had then.
   */
  async function anchorOf(parent: ThreadRecord, newest: ThreadRecord): Promise<string> {
    const known = newest.forkAnchor ?? olderAnchors.get(newest.id);
    if (known !== undefined) return known;
    const row = (await readTranscript(parent)).findLast(
      (entry) => "at" in entry && entry.at !== undefined && entry.at <= newest.createdAt,
    );
    // The group's id is no row's key, so the card sits above the first row.
    if (row === undefined) return `fg-${parent.id}`;
    olderAnchors.set(newest.id, row.key);
    return row.key;
  }

  async function canComplete(threadId: ThreadId): Promise<boolean> {
    if (checkComplete({ records, outbox }, threadId).kind !== "ok") return false;
    const activity = await readModel.activity(threadId);
    return activity !== undefined && busyRefusal(activity) === undefined;
  }

  async function branchOf(
    fork: ThreadRecord,
    pulled: ReadonlySet<ThreadId>,
  ): Promise<ForkBranchView | undefined> {
    const row = await readModel.chat(fork.id);
    if (row === undefined || fork.kind === "head") return undefined;
    const summary = fork.lifecycle === "completed" ? await summaryOf(fork) : undefined;
    return {
      id: fork.id,
      title: fork.title,
      kind: fork.kind,
      status: row.status,
      canComplete: await canComplete(fork.id),
      ...(summary === undefined ? {} : { summary }),
      canReopen: checkReopen(records, fork.id).kind === "ok",
      pulled: pulled.has(fork.id),
      waitsOn: fork.dependsOn.flatMap((id) => {
        const on = records.getThread(id);
        return on === undefined ? [] : [{ id, title: on.title }];
      }),
    };
  }

  return {
    async of(threadId) {
      const parent = records.getThread(threadId);
      if (parent === undefined) return [];
      const forks = records
        .listThreads({ treeId: parent.treeId, archived: true })
        .filter((thread) => thread.parentId === threadId && forkGroupId(thread) !== null);
      const newest = forks.at(-1);
      const id = newest === undefined ? null : forkGroupId(newest);
      if (newest === undefined || id === null) return [];
      const pulled = new Set(pulls.pulledFrom(threadId));
      const [anchorKey, built] = await Promise.all([
        anchorOf(parent, newest),
        Promise.all(forks.map((fork) => branchOf(fork, pulled))),
      ]);
      const branches = built.filter((branch) => branch !== undefined);
      return [
        {
          id,
          anchorKey,
          state: stateOf(forks),
          settled: forks.filter(isSettled).length,
          total: branches.length,
          branches,
        },
      ];
    },
  };
}
