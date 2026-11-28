/**
 * `record_decision` and `tree_recall` (tree workflow C2), for every node of a tree, Build and
 * Discuss alike. `record_decision` appends a `decision` entry in the call's own commit.
 * `tree_recall` reads the tree's journal through the {@link JournalStore} and returns at most
 * {@link TREE_RECALL_MAX} matching entries, newest first. Neither calls a model, and neither wakes
 * another node: an entry is read when a node asks for it.
 *
 * Replay-safe: a decision's entry id is the call id, so a rerun keeps the stored entry.
 */
import type { Context } from "@earendil-works/chord/context";
import { defineTool, type DocumentReader, type ToolRegistration } from "@earendil-works/pi-durable";
import {
  formatEntry,
  matchEntries,
  RECORD_DECISION_TOOL_NAME,
  RecordDecisionArgsSchema,
  TREE_RECALL_MAX,
  TREE_RECALL_TOOL_NAME,
  TreeRecallArgsSchema,
} from "@pi-canopy/shared/journal/recall";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { z } from "zod";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { appendJournalEntry, type JournalStore } from "./journal-store";

function parameters(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(schema, { io: "input" });
  return rest;
}

function failed(text: string) {
  return { output: [{ type: "text" as const, text }], isError: true };
}

function text(value: string) {
  return { output: [{ type: "text" as const, text: value }] };
}

async function threadDoc(
  read: DocumentReader,
  threadId: string,
  context: Context,
): Promise<ThreadDoc | undefined> {
  const parsed = ThreadDocSchema.safeParse(await read.snapshot(ThreadDocs, threadId, context));
  return parsed.success ? parsed.data : undefined;
}

const NOT_A_NODE = "This conversation is not a node of a tree.";

export function createRecordDecisionTool(): ToolRegistration {
  return defineTool({
    name: RECORD_DECISION_TOOL_NAME,
    description:
      "Record a decision the other nodes of this tree should follow, with its reason. Use it for " +
      "choices that shape shared code: a library, a data shape, a naming rule. Other nodes find " +
      "it with tree_recall; it wakes no one.",
    parameters: parameters(RecordDecisionArgsSchema),
    replay: "safe",
    execute: async (rawArgs, api, context) => {
      const args = RecordDecisionArgsSchema.safeParse(rawArgs);
      if (!args.success) return failed(z.prettifyError(args.error));
      const threadId = String(api.conversationId);
      const thread = await threadDoc(api, threadId, context);
      if (thread === undefined) return failed(NOT_A_NODE);
      await api.commit(
        (tx) =>
          appendJournalEntry(tx, {
            id: `decision/${threadId}/${api.callId}`,
            rootId: thread.rootId,
            nodeId: threadId,
            at: Date.now(),
            type: "decision",
            ...args.data,
          }),
        context,
      );
      return text("Decision recorded.");
    },
  });
}

/**
 * @param store The journal store; undefined until the server's routes ran, which happens before
 *   any run starts.
 */
export function createTreeRecallTool(store: () => JournalStore | undefined): ToolRegistration {
  return defineTool({
    name: TREE_RECALL_TOOL_NAME,
    description:
      "Search this tree's journal: the notes, decisions, contracts, commits and failures of " +
      "every node. Every word of query must appear in an entry or its paths (empty query: " +
      "everything). Filter with kinds and paths (a file or folder). Returns at most " +
      `${TREE_RECALL_MAX} entries, newest first. Ask this before re-reading another node's files.`,
    parameters: parameters(TreeRecallArgsSchema),
    replay: "safe",
    execute: async (rawArgs, api, context) => {
      const args = TreeRecallArgsSchema.safeParse(rawArgs);
      if (!args.success) return failed(z.prettifyError(args.error));
      const journal = store();
      if (journal === undefined) return failed("The journal is not ready yet. Try again.");
      const thread = await threadDoc(api, String(api.conversationId), context);
      if (thread === undefined) return failed(NOT_A_NODE);
      const found = matchEntries(await journal.query({ rootId: thread.rootId }), args.data);
      if (found.total === 0) return text("No journal entries match.");
      const titles = new Map<string, string>();
      for (const entry of found.entries) {
        const id = entry.nodeId;
        if (id === undefined || titles.has(id)) continue;
        titles.set(id, (await threadDoc(api, id, context))?.title ?? id);
      }
      const lines = found.entries.map((entry) => formatEntry(entry, (id) => titles.get(id) ?? id));
      if (found.total > found.entries.length) {
        lines.push(
          `${found.total - found.entries.length} older matches not shown; narrow the query.`,
        );
      }
      return { ...text(lines.join("\n")), details: { total: found.total } };
    },
  });
}
