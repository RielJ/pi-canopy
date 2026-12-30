/**
 * `record_decision` and `list_decisions`: what a node decided that other nodes of its tree must
 * follow. Without them a decision reaches a sibling only when the parent passes it on.
 */
import type { ThreadId, TreeId } from "@pi-canopy/shared/keys";
import { z } from "zod";
import type { Store } from "@/features/store/store";
import { stateName } from "../children/child-state";
import { idAndTitle } from "../messages/node-texts";
import type { ThreadRecords } from "../records/thread-records";
import { defineNodeTool, type NodeTool, toolError, toolText } from "../tools/define-tool";

/** The most decisions one `list_decisions` answers with; the newest win. */
export const MAX_LISTED = 50;

const DecisionRowSchema = z.object({
  id: z.number().int(),
  thread_id: z.string(),
  decision: z.string(),
  reason: z.string(),
  replaced_by: z.number().int().nullable(),
});
type DecisionRow = z.infer<typeof DecisionRowSchema>;

const lineOfText = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(max)
    .transform((text) => text.replaceAll(/\s+/g, " "));

const RecordArgsSchema = z.strictObject({
  decision: lineOfText(500).describe("What holds from now on, so that it reads on its own."),
  reason: lineOfText(500).describe("Why, and what you decided against."),
  replaces: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("The number of the decision that this one takes the place of."),
});

const ListArgsSchema = z.strictObject({
  query: z.string().trim().optional().describe("Words to find. Omit to list every decision."),
});

export function createDecisionTools({
  store,
  records,
  now,
}: {
  store: Pick<Store, "db">;
  records: Pick<ThreadRecords, "getThread">;
  now: () => number;
}): { readonly record_decision: NodeTool; readonly list_decisions: NodeTool } {
  const { db } = store;

  /** Every decision of the tree, oldest first. */
  const decisionsOf = (treeId: TreeId): DecisionRow[] =>
    db
      .prepare(
        `SELECT decisions.* FROM decisions JOIN threads ON threads.id = decisions.thread_id
           WHERE threads.tree_id = ? ORDER BY decisions.id`,
      )
      .all(treeId)
      .map((row) => DecisionRowSchema.parse(row));

  const authorOf = (threadId: ThreadId): string => {
    const author = records.getThread(threadId);
    if (author === undefined) return "a deleted node";
    return author.lifecycle === "dropped"
      ? `${idAndTitle(author)}, ${stateName(author)}`
      : idAndTitle(author);
  };

  return {
    record_decision: defineNodeTool({
      name: "record_decision",
      description:
        "Record a decision that other nodes of this tree must follow, such as a name, a format or " +
        "an interface. They find it with `list_decisions`; nobody is told of it.",
      args: RecordArgsSchema,
      execute({ decision, reason, replaces }, { threadId }) {
        const me = records.getThread(threadId);
        if (me === undefined) return toolError("This node has no record.");
        if (replaces !== undefined) {
          const old = decisionsOf(me.treeId).find((row) => row.id === replaces);
          if (old === undefined) return toolError(`This tree has no decision ${replaces}.`);
          if (old.replaced_by !== null) {
            return toolError(`Decision ${replaces} was already replaced by ${old.replaced_by}.`);
          }
        }
        const { lastInsertRowid } = db
          .prepare(
            "INSERT INTO decisions (thread_id, decision, reason, created_at) VALUES (?, ?, ?, ?)",
          )
          .run(threadId, decision, reason, now());
        const id = Number(lastInsertRowid);
        if (replaces === undefined) return toolText(`Recorded as decision ${id}.`);
        db.prepare("UPDATE decisions SET replaced_by = ? WHERE id = ?").run(id, replaces);
        return toolText(`Recorded as decision ${id}, in place of ${replaces}.`);
      },
    }),

    list_decisions: defineNodeTool({
      name: "list_decisions",
      description:
        "List what nodes of this tree decided and why, oldest first, without what was replaced.",
      args: ListArgsSchema,
      execute({ query = "" }, { threadId }) {
        const me = records.getThread(threadId);
        if (me === undefined) return toolError("This node has no record.");
        const words = query.toLowerCase().split(/\s+/);
        const found = decisionsOf(me.treeId).filter((row) => {
          const text = `${row.decision} ${row.reason}`.toLowerCase();
          return row.replaced_by === null && words.every((word) => text.includes(word));
        });
        if (found.length === 0) {
          return toolText(query === "" ? "No decisions yet." : "No decisions match.");
        }
        const shown = found.slice(-MAX_LISTED);
        const left = found.length - shown.length;
        return toolText(
          [
            ...(left === 0 ? [] : [`${left} older ones are not shown: use \`query\`.`]),
            ...shown.map(
              (row) => `${row.id}. ${row.decision} (${authorOf(row.thread_id)}) Why: ${row.reason}`,
            ),
          ].join("\n"),
        );
      },
    }),
  };
}
