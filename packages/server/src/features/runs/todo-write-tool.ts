/**
 * `todo_write({ items })` (side panel SP-22 to SP-24): a build node keeps a checklist of its work.
 * Each call sends the whole list; the panel reads the latest call's arguments from the transcript
 * (`@pi-canopy/shared/todos/todo`). The result is one line, not the list, so output tokens stay low.
 * An invalid list returns the validation error and changes nothing. Replay-safe: it writes nothing.
 */
import {
  defineTool,
  type ToolExecutionResult,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import {
  MAX_TODO_ITEMS,
  TODO_WRITE_TOOL_NAME,
  TodoWriteArgsSchema,
} from "@pi-canopy/shared/todos/todo";
import { z } from "zod";

function parameters(): Record<string, unknown> {
  const { $schema: _dropped, ...rest } = z.toJSONSchema(TodoWriteArgsSchema, { io: "input" });
  return rest;
}

/** Pure: the tool's result for its raw arguments. */
export function todoWriteResult(rawArgs: unknown): ToolExecutionResult {
  const args = TodoWriteArgsSchema.safeParse(rawArgs);
  if (!args.success) {
    return {
      output: [{ type: "text", text: `Checklist not saved: ${z.prettifyError(args.error)}` }],
      isError: true,
    };
  }
  const done = args.data.items.filter((item) => item.status === "done").length;
  return {
    output: [{ type: "text", text: `Checklist saved: ${done}/${args.data.items.length} done.` }],
  };
}

export function createTodoWriteTool(): ToolRegistration {
  return defineTool({
    name: TODO_WRITE_TOOL_NAME,
    description:
      "Keep a checklist of your work, shown to the user beside the chat. Use it when the task " +
      "has 3 or more steps; skip it for small tasks. Send the whole list each call (it replaces " +
      `the last one), at most ${MAX_TODO_ITEMS} items, at most one in_progress. Mark an item ` +
      "done only after you verified it, for example with a passing check.",
    parameters: parameters(),
    replay: "safe",
    execute: async (rawArgs) => todoWriteResult(rawArgs),
  });
}
