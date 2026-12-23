/**
 * Runs a node's canopy tool calls at most once. A harness that reconnects or replays a session can
 * send the same `callId` again; the `tool_calls` table answers it.
 *
 * - The call is marked `started` in its own commit. Its record writes and its result then commit
 *   together, so a stored result means the writes exist and a missing one means they do not.
 * - A replay of a finished call returns the stored result. A replay of one that never finished
 *   returns {@link INTERRUPTED_TEXT}.
 * - A tool that throws leaves no writes and no row, so the call can be sent again.
 */
import { JsonObjectSchema } from "@pi-canopy/shared/json";
import type { ThreadId } from "@pi-canopy/shared/keys";
import type { Logger } from "pino";
import { z } from "zod";
import type { CanopyTool, CanopyToolResult } from "@/features/harness/port/harness";
import type { Store } from "@/features/store/store";
import type { ThreadRecords } from "../records/thread-records";
import type { NodeTool } from "./define-tool";

export const INTERRUPTED_TEXT =
  "This tool call was interrupted before it finished and is not run again, because running it twice could repeat its effect. Check its effect, then call it again with a new call if needed.";

const ToolCallRowSchema = z.discriminatedUnion("state", [
  z.object({ state: z.literal("started") }),
  z.object({
    state: z.literal("done"),
    result_kind: z.enum(["ok", "error"]),
    result_text: z.string(),
  }),
]);

export interface ToolCalls {
  /** `tool` as the harness gets it for one node. */
  bind(args: { readonly tool: NodeTool; readonly threadId: ThreadId }): CanopyTool;
}

export function createToolCalls({
  store,
  records,
  log,
  now = Date.now,
}: {
  store: Store;
  records: Pick<ThreadRecords, "batch" | "getThread">;
  log: Logger;
  now?: () => number;
}): ToolCalls {
  const { db } = store;

  function lookup(threadId: ThreadId, callId: string): CanopyToolResult | undefined {
    const raw = db
      .prepare(
        `SELECT state, result_kind, result_text FROM tool_calls
           WHERE thread_id = ? AND call_id = ?`,
      )
      .get(threadId, callId);
    if (raw === undefined) return undefined;
    const row = ToolCallRowSchema.parse(raw);
    return row.state === "started"
      ? { kind: "error", text: INTERRUPTED_TEXT }
      : { kind: row.result_kind, text: row.result_text };
  }

  return {
    bind: ({ tool, threadId }) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
      async execute({ callId, input }) {
        const known = lookup(threadId, callId);
        if (known !== undefined) return known;
        const prepared = await tool.prepare(JsonObjectSchema.parse(input), threadId);
        // A replay can have run while this one was preparing.
        const ranMeanwhile = lookup(threadId, callId);
        if (ranMeanwhile !== undefined) return ranMeanwhile;
        if (prepared.kind === "invalid") return { kind: "error", text: prepared.message };
        if (records.getThread(threadId) === undefined) {
          return { kind: "error", text: "This node has no record." };
        }

        db.prepare(
          `INSERT INTO tool_calls (thread_id, call_id, tool, state, started_at)
             VALUES (?, ?, ?, 'started', ?)`,
        ).run(threadId, callId, tool.name, now());
        let outcome;
        try {
          outcome = records.batch(() => {
            const ran = prepared.run({ threadId, key: `${threadId}:${callId}` });
            db.prepare(
              `UPDATE tool_calls SET state = 'done', result_kind = ?, result_text = ?
                 WHERE thread_id = ? AND call_id = ?`,
            ).run(ran.result.kind, ran.result.text, threadId, callId);
            return ran;
          });
        } catch (error) {
          db.prepare("DELETE FROM tool_calls WHERE thread_id = ? AND call_id = ?").run(
            threadId,
            callId,
          );
          throw error;
        }
        try {
          await outcome.afterCommit?.();
        } catch (err) {
          log.warn({ err, threadId, tool: tool.name }, "a tool's effect after its commit failed");
        }
        return outcome.result;
      },
    }),
  };
}
