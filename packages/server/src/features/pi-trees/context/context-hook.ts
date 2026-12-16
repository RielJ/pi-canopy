/**
 * The server's answer to a pi node's context hooks (`canopy.hook`): canopy's prompt text at
 * `before_agent_start`, the coordination block at `session_compact`. A read that fails gives no
 * text, so the run goes ahead with pi's own prompt.
 */
import type { TreeReader } from "@/features/engine/ports/tree-store";
import type { NodeRow } from "../tree-rows";
import { readCoordination } from "./coordination-hook";
import { readNodePrompt } from "./node-prompt";

export type ContextHook = "before_agent_start" | "session_compact";

export interface ContextHookReply {
  messages: string[];
  systemPromptAppend?: string;
  summaryAppend?: string;
}

export async function answerContextHook(input: {
  store: TreeReader;
  row: Pick<NodeRow, "id" | "cwd">;
  hook: ContextHook;
  onError: (error: unknown) => void;
}): Promise<ContextHookReply> {
  const { store, row, hook, onError } = input;
  try {
    if (hook === "before_agent_start") {
      const text = await readNodePrompt(store, { nodeId: row.id, cwd: row.cwd });
      return { messages: [], ...(text === undefined ? {} : { systemPromptAppend: text }) };
    }
    const block = await readCoordination(store, row.id);
    return { messages: [], ...(block === undefined ? {} : { summaryAppend: `\n\n${block}` }) };
  } catch (error) {
    onError(error);
    return { messages: [] };
  }
}
