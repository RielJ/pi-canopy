/**
 * The `tool_results` table as the router's {@link ToolCallLog}. A result row is written in the same
 * SQLite transaction as the tool's effects (`SqliteTreeStore.transactWith`).
 */
import { z } from "zod";
import type { CanopyToolCall, CanopyToolResult } from "@/features/engine/tools/canopy-tool";
import type { LoggedCall, ToolCallLog } from "@/features/engine/tools/tool-router";
import type { Store } from "@/features/store/open-store";
import type { SqliteTreeStore } from "./tree-store-sqlite";

const ResultSchema: z.ZodType<CanopyToolResult> = z.object({
  content: z.array(
    z.union([
      z.object({ type: z.literal("text"), text: z.string() }),
      z.object({ type: z.literal("image"), mimeType: z.string(), data: z.string() }),
    ]),
  ),
  isError: z.boolean(),
  details: z.json().optional(),
});

const RowSchema = z.union([
  z.object({ state: z.literal("started"), result_json: z.null() }),
  z.object({ state: z.literal("done"), result_json: z.string() }),
]);

export function sqliteToolCallLog({
  store,
  trees,
  now = Date.now,
}: {
  readonly store: Store;
  readonly trees: SqliteTreeStore;
  readonly now?: () => number;
}): ToolCallLog {
  const select = store.db.prepare(
    "SELECT state, result_json FROM tool_results WHERE node_id = ? AND tool_call_id = ?",
  );
  const insertStarted = store.db.prepare(
    `INSERT INTO tool_results (node_id, tool_call_id, name, state, result_json, created_at)
     VALUES (?, ?, ?, 'started', NULL, ?)`,
  );
  const upsertDone = store.db.prepare(
    `INSERT INTO tool_results (node_id, tool_call_id, name, state, result_json, created_at)
     VALUES (?, ?, ?, 'done', ?, ?)
     ON CONFLICT (node_id, tool_call_id) DO UPDATE SET state = 'done', result_json = excluded.result_json`,
  );
  const remove = store.db.prepare(
    "DELETE FROM tool_results WHERE node_id = ? AND tool_call_id = ? AND state = 'started'",
  );
  const key = (call: CanopyToolCall) => `${call.nodeId}:${call.toolCallId}`;

  return {
    lookup: async (call): Promise<LoggedCall | undefined> => {
      const raw = select.get(call.nodeId, call.toolCallId);
      if (raw === undefined) return undefined;
      const row = RowSchema.parse(raw);
      if (row.state === "started") return { state: "started" };
      return { state: "done", result: ResultSchema.parse(JSON.parse(row.result_json)) };
    },
    start: async (call, name) => {
      store.transaction((sql) => {
        insertStarted.run(call.nodeId, call.toolCallId, name, now());
        sql.changed({ table: "tool_results", key: key(call), op: "insert" });
      });
    },
    forget: async (call) => {
      store.transaction((sql) => {
        if (remove.run(call.nodeId, call.toolCallId).changes > 0) {
          sql.changed({ table: "tool_results", key: key(call), op: "delete" });
        }
      });
    },
    transactCall: (call, name, write) =>
      trees.transactWith(write, (sql, result) => {
        upsertDone.run(call.nodeId, call.toolCallId, name, JSON.stringify(result), now());
        sql.changed({ table: "tool_results", key: key(call), op: "update" });
      }),
  };
}
