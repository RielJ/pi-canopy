/**
 * The server's answer to a pi node's context hooks (`canopy.hook`):
 *
 * - `before_agent_start`: canopy's prompt text, the notices other nodes left (slice 35b), and
 *   whether the host reports this run's writes.
 * - `session_compact`: the coordination block.
 * - `wrote`: the warning for writes into other nodes' `owns` (`owns-hook.ts`).
 *
 * A read that fails gives no text, so the run goes ahead with pi's own prompt.
 */
import type { TreeStore } from "@/features/engine/ports/tree-store";
import { answerWrote, drainNotices, watchesWrites } from "../owns/owns-hook";
import type { NodeRow } from "../tree-rows";
import { readCoordination } from "./coordination-hook";
import { readNodePrompt } from "./node-prompt";

export type ContextHook =
  | { readonly hook: "before_agent_start" }
  | { readonly hook: "session_compact" }
  | { readonly hook: "wrote"; readonly toolCallId: string; readonly paths: readonly string[] };

export interface ContextHookReply {
  messages: string[];
  systemPromptAppend?: string;
  summaryAppend?: string;
  watchWrites?: boolean;
  warning?: string;
}

export async function answerContextHook(input: {
  store: TreeStore;
  row: Pick<NodeRow, "id" | "cwd">;
  request: ContextHook;
  onError: (error: unknown) => void;
  now?: () => number;
}): Promise<ContextHookReply> {
  const { store, row, request, onError, now = Date.now } = input;
  try {
    if (request.hook === "before_agent_start") {
      const [text, messages, watch] = await Promise.all([
        readNodePrompt(store, { nodeId: row.id, cwd: row.cwd }),
        drainNotices(store, row.id),
        watchesWrites(store, row.id),
      ]);
      return {
        messages,
        ...(text === undefined ? {} : { systemPromptAppend: text }),
        ...(watch ? { watchWrites: true } : {}),
      };
    }
    if (request.hook === "wrote") {
      const warning = await answerWrote({
        store,
        nodeId: row.id,
        toolCallId: request.toolCallId,
        paths: request.paths,
        now,
      });
      return { messages: [], ...(warning === undefined ? {} : { warning }) };
    }
    const block = await readCoordination(store, row.id);
    return { messages: [], ...(block === undefined ? {} : { summaryAppend: `\n\n${block}` }) };
  } catch (error) {
    onError(error);
    return { messages: [] };
  }
}
