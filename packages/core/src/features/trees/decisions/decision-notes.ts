/**
 * Tells a node the decisions it must follow, before its brief or its next message. A message of
 * their own would start a turn. Each node hears of a decision once.
 *
 * A node hears what the leads above it decided, what is marked for the whole tree, and what took
 * the place of one of these, of its own, or of one it was told. `list_decisions` has the rest.
 */
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { Store } from "@/features/store/store";
import { canopyNote } from "../messages/node-texts";
import type { Rider } from "../owns/owns-check";
import type { ThreadRecords } from "../records/thread-records";
import { createDecisionStore, type DecisionRow } from "./decision-store";

/** Decisions one note has; the newest win, and the rest are counted. */
export const MAX_TOLD = 20;

export interface DecisionNotes {
  /** What the node has not been told yet. */
  riderFor(threadId: ThreadId): Rider | undefined;
}

export function createDecisionNotes({
  store,
  records,
}: {
  store: Pick<Store, "db">;
  records: Pick<ThreadRecords, "getThread">;
}): DecisionNotes {
  const { db } = store;
  const decisions = createDecisionStore({ store, records });

  function leadsAbove(threadId: ThreadId): Set<string> {
    const above = new Set<ThreadId>();
    let id = records.getThread(threadId)?.parentId ?? null;
    while (id !== null && !above.has(id)) {
      above.add(id);
      id = records.getThread(id)?.parentId ?? null;
    }
    return above;
  }

  return {
    riderFor(threadId) {
      const node = records.getThread(threadId);
      if (node === undefined) return undefined;
      const all = decisions.ofTree(node.treeId);
      if (all.length === 0) return undefined;
      const told = new Set(
        db
          .prepare("SELECT decision_id FROM decision_tells WHERE thread_id = ?")
          .all(threadId)
          .map((row) => row["decision_id"]),
      );
      const above = leadsAbove(threadId);
      const replacedBy = (row: DecisionRow) => all.filter((old) => old.replaced_by === row.id);
      /** Itself, or through one it took the place of, also when the node never heard of that one. */
      const applies = (row: DecisionRow): boolean =>
        row.whole_tree === 1 ||
        row.thread_id === threadId ||
        above.has(row.thread_id) ||
        told.has(row.id) ||
        replacedBy(row).some(applies);
      const news = all.filter(
        (row) =>
          row.replaced_by === null &&
          row.thread_id !== threadId &&
          !told.has(row.id) &&
          applies(row),
      );
      if (news.length === 0) return undefined;
      const shown = news.slice(-MAX_TOLD);
      const left = news.length - shown.length;
      const lines = shown.map((row) => {
        const old = replacedBy(row).map(({ id }) => id);
        const instead = old.length === 0 ? "" : ` In place of ${old.join(", ")}.`;
        return `- ${decisions.lineOf(row)}${instead}`;
      });
      if (left > 0) lines.push(`- and ${left} older: see \`list_decisions\``);
      return {
        text: canopyNote(`Decisions you must follow:\n\n${lines.join("\n")}`),
        delivered() {
          const insert = db.prepare(
            "INSERT OR IGNORE INTO decision_tells (decision_id, thread_id) VALUES (?, ?)",
          );
          for (const { id } of news) insert.run(id, threadId);
        },
      };
    },
  };
}
