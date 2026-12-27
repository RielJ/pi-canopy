/**
 * Tells a session that one it started is finished: merged into its base branch, or closed (GR-3).
 * Both are the user's doing, so these messages cannot keep two sessions going by themselves.
 */
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import type { CloseOutcome } from "@pi-canopy/shared/threads/thread-fields";
import type { Logger } from "pino";
import type { TreeLifecycle } from "../close/lifecycle";
import type { SummaryOf } from "../finish/node-summary";
import type { ReadFeatureMerge } from "../graft/feature-merge-state";
import { canopyNote } from "../messages/node-texts";
import type { ThreadRecords } from "../records/thread-records";
import type { NodeOutbox } from "../sessions/node-outbox";
import type { FinishNews } from "./closing-card";

export type Finish =
  | { readonly kind: "merged"; readonly sha: string }
  | { readonly kind: "closed"; readonly outcome: CloseOutcome; readonly at: number };

export interface SessionFinished {
  /**
   * Reads what the message needs while the session can still be read. Call what it returns once the
   * session finished. Neither throws.
   */
  prepare(treeId: TreeId): Promise<(finish: Finish) => void>;
}

/** The same close and merge, and the session that started the tree hears about it. */
export function tellStarters(
  { close, graft }: Pick<TreeLifecycle, "close" | "graft">,
  finished: SessionFinished,
  news: Pick<FinishNews, "during">,
): Pick<TreeLifecycle, "close" | "graft"> {
  return {
    close: {
      ...close,
      close: (input) =>
        news.during(input.threadId, async () => {
          const tell = await finished.prepare(input.threadId);
          const result = await close.close(input);
          if (result.kind === "closed") {
            tell({ kind: "closed", outcome: result.closed.outcome, at: result.closed.at });
          }
          return result;
        }),
    },
    graft: {
      ...graft,
      mergeFeature: (treeId) =>
        news.during(treeId, async () => {
          const tell = await finished.prepare(treeId);
          const result = await graft.mergeFeature(treeId);
          if ("result" in result && result.result === "merged") {
            tell({ kind: "merged", sha: result.sha });
          }
          return result;
        }),
    },
  };
}

const SUMMARY_MAX = 4000;

export function createSessionFinished({
  records,
  outbox,
  summaryOf,
  featureMerge,
  kick,
  log,
}: {
  records: Pick<ThreadRecords, "getThread" | "getTree">;
  outbox: Pick<NodeOutbox, "post">;
  summaryOf: SummaryOf;
  featureMerge: ReadFeatureMerge;
  kick: (treeId: TreeId) => void;
  log: Logger;
}): SessionFinished {
  async function read(treeId: TreeId) {
    const tree = records.getTree(treeId);
    if (tree === undefined || tree.driverId === null) return undefined;
    const starterId: ThreadId = tree.driverId;
    if (records.getThread(starterId) === undefined) return undefined;
    const [summary, merge] = await Promise.all([summaryOf(treeId), featureMerge(tree)]);
    return {
      tree,
      starterId,
      summary: summary.ok ? summary.value : undefined,
      isMerged: merge?.mergeState === "merged",
    };
  }

  return {
    async prepare(treeId) {
      const found = await read(treeId).catch((err: unknown) => {
        log.warn({ err, treeId }, "reading a finished session failed");
        return undefined;
      });
      if (found === undefined) return () => {};
      const { tree, starterId, summary, isMerged } = found;
      return (finish) => {
        // It heard about the merge already.
        if (finish.kind === "closed" && finish.outcome === "done" && isMerged) return;
        const what =
          finish.kind === "merged"
            ? `was merged into \`${tree.repo.baseBranch}\``
            : finish.outcome === "done"
              ? "was closed as done, without a merge by canopy"
              : "was abandoned by the user";
        const word =
          summary === undefined
            ? ""
            : `\n\nThe last thing it said:\n\n${
                summary.length > SUMMARY_MAX ? `${summary.slice(0, SUMMARY_MAX)}…` : summary
              }`;
        try {
          outbox.post({
            key: `session-finished:${treeId}:${finish.kind === "merged" ? finish.sha : finish.at}`,
            threadId: starterId,
            text: canopyNote(
              `The session "${tree.title}" you started ${what}. Tell the user in a line or two. ` +
                "When every session you started is finished and nothing is left to do, call " +
                `\`propose_complete\`.${word}`,
            ),
          });
          const starter = records.getThread(starterId);
          if (starter !== undefined) kick(starter.treeId);
        } catch (err) {
          log.warn({ err, treeId }, "telling a session that one it started is finished failed");
        }
      };
    },
  };
}
