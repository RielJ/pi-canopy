/** What the task tools share: who calls, in which project, and the priority argument. */
import type { ProjectId, ThreadId } from "@pi-canopy/shared/keys";
import { TaskPrioritySchema } from "@pi-canopy/shared/tasks/task";
import type { ThreadRecords } from "@/features/trees/records/thread-records";
import { toolError, type ToolOutcome } from "@/features/trees/tools/define-tool";
import type { TaskService } from "./task-service";

export const PriorityArgSchema = TaskPrioritySchema.optional().describe(
  "urgent: blocks the feature or breaks the main flow. high: a real defect users will hit. " +
    "medium: a normal fix or feature. low: polish. Leave it out when unsure; the user triages.",
);

export type TaskToolDeps = {
  readonly records: Pick<ThreadRecords, "getThread" | "getTree">;
  /** Called only when a tool runs. Absent: the server has no tasks. */
  readonly tasks?: (() => TaskService) | undefined;
};

/** The task project is the project of the calling node's tree. */
export function taskCaller(
  { records, tasks }: TaskToolDeps,
  threadId: ThreadId,
):
  | { readonly ok: true; readonly service: TaskService; readonly projectId: ProjectId }
  | { readonly ok: false; readonly refused: ToolOutcome } {
  const refuse = (text: string) => ({ ok: false, refused: toolError(text) }) as const;
  if (tasks === undefined) return refuse("This server has no tasks.");
  const thread = records.getThread(threadId);
  const tree = thread === undefined ? undefined : records.getTree(thread.treeId);
  if (tree === undefined) return refuse("This node is gone.");
  if (tree.projectId === null) return refuse("This tree belongs to no project.");
  return { ok: true, service: tasks(), projectId: tree.projectId };
}
