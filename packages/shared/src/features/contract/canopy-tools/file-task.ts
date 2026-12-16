import { z } from "zod";
import { TaskRefSchema } from "../tasks/task";

/** The agent tool that files a task (tracker spec FR-A1). */
export const FILE_TASK_TOOL_NAME = "file_task";

/**
 * `file_task` result `details`. `duplicate` created nothing: take or link a match, or call again
 * with `distinct: true` and a `reason`. The transcript's Filed card renders `filed`.
 */
export const FileTaskResultSchema = z.discriminatedUnion("outcome", [
  z.object({ outcome: z.literal("filed"), task: TaskRefSchema }),
  z.object({ outcome: z.literal("duplicate"), matches: z.array(TaskRefSchema).min(1) }),
]);
export type FileTaskResult = z.infer<typeof FileTaskResultSchema>;
