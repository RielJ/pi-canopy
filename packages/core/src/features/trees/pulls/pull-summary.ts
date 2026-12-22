/**
 * Pulls a node's result into another node of its tree: the target gets the source's last report,
 * else its last reply, as a message. No files move.
 *
 * A fork group is the user's forks of one node. Pulling it sends that node the result of each done
 * fork, and leaves out what the last pull of a fork already sent. Cancelling it drops the open ones,
 * and ends a Split with AI.
 *
 * The message and the pull's record are written together, so a request cut off by a restart and sent
 * again posts nothing twice.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { DropRequest, PullSummaryRequest } from "@pi-canopy/shared/threads/thread-requests";
import { ApiRouteError } from "@/app/errors";
import type { TranscriptEntry } from "@/features/harness/port/transcript";
import { conflict, notFound } from "../cards/answer-card";
import { isOpen } from "../children/child-state";
import type { ChildScheduler } from "../children/scheduler";
import type { DropNode } from "../finish/drop-nodes";
import { lastSummary } from "../finish/node-summary";
import { pullText } from "../messages/node-texts";
import { forkGroupId, forkGroupSource } from "../read-model/views";
import type { ThreadRecord, ThreadRecords } from "../records/thread-records";
import type { SplitRecords } from "../forks/split-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import type { PullRecords } from "./pull-records";

export interface PullSummary {
  pull(targetId: ThreadId, request: PullSummaryRequest): Promise<void>;
  pullForkGroup(groupId: string, requestId: string): Promise<void>;
  cancelFork(groupId: string, requestId: DropRequest["requestId"]): Promise<void>;
}

const badRequest = (message: string): ApiRouteError =>
  new ApiRouteError({ status: 400, code: "bad_request", message });

export function createPullSummary({
  records,
  pulls,
  splits,
  outbox,
  scheduler,
  readTranscript,
  dropNode,
}: {
  records: ThreadRecords;
  pulls: PullRecords;
  splits: Pick<SplitRecords, "get" | "remove">;
  outbox: Pick<NodeOutbox, "post">;
  scheduler: Pick<ChildScheduler, "kick">;
  /** Opens no session, so a done node's folder does not come back. */
  readTranscript: (thread: ThreadRecord) => Promise<readonly TranscriptEntry[]>;
  dropNode: DropNode;
}): PullSummary {
  function threadOf(threadId: ThreadId): ThreadRecord {
    const thread = records.getThread(threadId);
    if (thread === undefined) throw notFound(`No thread ${threadId}`);
    return thread;
  }

  /** A node that can get a message now. */
  function receiver(threadId: ThreadId): ThreadRecord {
    const target = threadOf(threadId);
    if (records.getTree(target.treeId)?.closed !== null) {
      throw conflict("This tree is closed. Reopen it first.");
    }
    if (target.archived) throw conflict("This node is archived. Unarchive it first.");
    if (target.lifecycle === "draft") throw conflict("This node has not started yet.");
    if (!isOpen(target)) throw conflict("This node is finished. Reopen it first.");
    return target;
  }

  function send(args: {
    readonly targetId: ThreadId;
    readonly requestId: string;
    readonly results: readonly { readonly source: ThreadRecord; readonly text: string }[];
  }): void {
    const { targetId, requestId, results } = args;
    const { treeId } = records.batch(() => {
      // It can have closed or finished while the transcripts were read.
      const target = receiver(targetId);
      for (const { source, text } of results) {
        const pull = { targetId, sourceId: source.id, requestId, text };
        if (records.getThread(source.id) === undefined || pulls.isRepeat(pull)) continue;
        outbox.post({
          key: `pull:${targetId}:${source.id}:${requestId}`,
          threadId: targetId,
          text: pullText(source, text),
        });
        pulls.save(pull);
        // Sends the header again, with its `pulledFrom`.
        records.touch(targetId);
      }
      return target;
    });
    scheduler.kick(treeId);
  }

  const forksOf = (groupId: string): ThreadRecord[] =>
    records.listThreads({ archived: true }).filter((thread) => forkGroupId(thread) === groupId);

  /** The forks of a group, and the node they were forked from. */
  function groupOf(groupId: string): { source: ThreadRecord; forks: readonly ThreadRecord[] } {
    const forks = forksOf(groupId);
    const parentId = forks[0]?.parentId;
    if (parentId == null) throw notFound(`No fork group ${groupId}`);
    return { source: threadOf(parentId), forks };
  }

  return {
    async pull(targetId, { requestId, fromThreadId }) {
      const target = receiver(targetId);
      const source = threadOf(fromThreadId);
      if (source.id === target.id) throw badRequest("A node cannot pull its own result.");
      if (source.treeId !== target.treeId) throw badRequest("Both nodes must be in one tree.");
      const text = lastSummary(await readTranscript(source));
      if (text === undefined) throw conflict(`"${source.title}" has no result to pull yet.`);
      send({ targetId, requestId, results: [{ source, text }] });
    },

    async pullForkGroup(groupId, requestId) {
      const { source: target, forks } = groupOf(groupId);
      receiver(target.id);
      const done = forks.filter(({ lifecycle }) => lifecycle === "completed");
      const read = await Promise.all(
        done.map(async (source) => ({ source, text: lastSummary(await readTranscript(source)) })),
      );
      const results = read.flatMap(({ source, text }) =>
        text === undefined ? [] : [{ source, text }],
      );
      if (results.length === 0) throw conflict("No fork of this group is done with a result yet.");
      send({
        targetId: target.id,
        requestId,
        results: results.filter(
          ({ source, text }) => !pulls.hasText({ targetId: target.id, sourceId: source.id, text }),
        ),
      });
    },

    async cancelFork(groupId, requestId) {
      const sourceId = forkGroupSource(groupId);
      const isSplit = sourceId !== undefined && splits.get(sourceId) !== undefined;
      // A split that still runs finds itself gone, and adds no drafts.
      if (isSplit) {
        splits.remove(sourceId);
        records.touch(sourceId);
      }
      const forks = forksOf(groupId);
      if (forks.length === 0 && !isSplit) throw notFound(`No fork group ${groupId}`);
      for (const fork of forks) {
        // One at a time: dropping one also drops what is below it.
        if (isOpen(threadOf(fork.id))) await dropNode(fork.id, { requestId });
      }
    },
  };
}
