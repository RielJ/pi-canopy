import { z } from "zod";

/**
 * The build node's checklist (side panel SP-22 to SP-25). The agent sends the whole list on each
 * `todo_write` call; the transcript keeps the calls, so the latest call's arguments are the list,
 * and the thread's live sync topic carries it to the panel with no store of its own.
 */

export const TODO_WRITE_TOOL_NAME = "todo_write";

export const TODO_STATUSES = ["pending", "in_progress", "done"] as const;
export const TodoStatusSchema = z.enum(TODO_STATUSES);
export type TodoStatus = z.infer<typeof TodoStatusSchema>;

export const MAX_TODO_ITEMS = 20;
export const MAX_TODO_CONTENT_LENGTH = 200;

export const TodoItemSchema = z.strictObject({
  content: z.string().trim().min(1).max(MAX_TODO_CONTENT_LENGTH),
  status: TodoStatusSchema,
});
export type TodoItem = z.infer<typeof TodoItemSchema>;

export const TodoWriteArgsSchema = z
  .strictObject({ items: z.array(TodoItemSchema).max(MAX_TODO_ITEMS) })
  .refine((args) => args.items.filter((item) => item.status === "in_progress").length <= 1, {
    message: "At most one item can be in_progress.",
    path: ["items"],
  });
export type TodoWriteArgs = z.infer<typeof TodoWriteArgsSchema>;
