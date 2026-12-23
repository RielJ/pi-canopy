/**
 * `POST /roots`: a tree with its head thread, the head's harness session, and the optional first
 * message. A head that edits (`headMode: "build"`) runs in its own worktree on its own branch; a
 * Discuss head runs in the repo path.
 */
import { randomUUID } from "node:crypto";
import type { HarnessId } from "@pi-canopy/shared/harness";
import type { ProjectId } from "@pi-canopy/shared/keys";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import type { ModelRef } from "@pi-canopy/shared/threads/thread-requests";
import type { CreateRootRequest } from "@pi-canopy/shared/tree/tree-requests";
import {
  type CreateTreeResponse,
  CreateTreeResponseSchema,
} from "@pi-canopy/shared/tree/tree-routes";
import type { Task } from "@pi-canopy/shared/tasks/task";
import type { UserPart } from "@pi-canopy/shared/transcript/transcript-parts";
import { ApiRouteError } from "@/app/errors";
import { RequestIdSchema } from "@/features/harness/port/ids";
import { failureError } from "@/features/tasks/task-errors";
import type { TaskService } from "@/features/tasks/task-service";
import type { ReadModel } from "../read-model/read-model";
import type { ThreadRecords } from "../records/thread-records";
import type { NodeSessions } from "../sessions/node-sessions";
import type { NameThread } from "../titles/name-thread";
import { firstLineTitle } from "../titles/thread-title";
import type { RequestReplays } from "./request-replays";
import type { ResolveRepo } from "./resolve-repo";
import { taskStartInstructions } from "./task-start-instructions";

/** The replay key's route part. */
export const CREATE_TREE_ROUTE = "POST /roots";

const UNTITLED = "Untitled";

function titleFrom(body: CreateRootRequest, task: Task | undefined): string {
  if (body.title !== undefined) return body.title;
  return task?.title ?? (firstLineTitle(body.message ?? "") || UNTITLED);
}

/** FR-R9: the task comes first, then what the user wrote. */
function taskMessage(task: Task, message: string | undefined): string {
  return [`Task ${task.slug} (${task.kind}): ${task.title}`, task.body, message ?? ""]
    .filter((part) => part.trim() !== "")
    .join("\n\n");
}

function firstMessageParts(
  body: CreateRootRequest,
  task: Task | undefined,
): UserPart[] | undefined {
  const markdown = task === undefined ? body.message : taskMessage(task, body.message);
  if (markdown === undefined) return undefined;
  const images = (body.images ?? []).map((image): UserPart => ({
    type: "image",
    mimeType: image.mimeType,
    data: image.data,
  }));
  return [{ type: "text", markdown }, ...images];
}

/**
 * The project a new tree belongs to, with what its trees start with when the request does not say.
 * Throws an `ApiRouteError` when the request fits no project.
 */
export type ResolveTreeProject = (
  /** Its project, its folder, or both. */
  request: Partial<Pick<CreateRootRequest, "projectId" | "repoPath">>,
) => Promise<{
  readonly projectId: ProjectId;
  readonly repoPath: string;
  readonly harness?: HarnessId;
  readonly model?: ModelRef;
  readonly mode?: ThreadMode;
}>;

export type CreateTree = (body: CreateRootRequest) => Promise<CreateTreeResponse>;

export function createTreeHandler({
  records,
  readModel,
  replays,
  resolveRepo,
  harness: harnessId,
  sessions,
  headMode = "discuss",
  nameThread,
  resolveProject,
  tasks: tasksOf,
  now = Date.now,
}: {
  records: ThreadRecords;
  readModel: ReadModel;
  replays: RequestReplays;
  resolveRepo: ResolveRepo;
  /** The harness a new tree runs on when neither the request nor the project names one. */
  harness: HarnessId;
  sessions: Pick<NodeSessions, "startHead" | "discardHead">;
  /** The head's mode. A `build` head's session cwd is its worktree. Default `discuss`. */
  headMode?: ThreadMode;
  /** Gives a tree that was sent without a title a better one than its first line, later. */
  nameThread: NameThread;
  /** Absent: a tree has the project its request names, unchecked. */
  resolveProject?: ResolveTreeProject;
  /** Absent: a tree cannot start on a task. */
  tasks?: (() => Pick<TaskService, "checkTake" | "store" | "takeOnCreate">) | undefined;
  now?: () => number;
}): CreateTree {
  /** Requests that are still being answered, so a repeat does not start a second tree. */
  const running = new Map<string, Promise<CreateTreeResponse>>();

  async function create(body: CreateRootRequest): Promise<CreateTreeResponse> {
    const replay = replays.find({
      route: CREATE_TREE_ROUTE,
      requestId: body.requestId,
      schema: CreateTreeResponseSchema,
    });
    if (replay !== undefined) return replay;

    const project = await resolveProject?.(body);
    const resolved = await resolveRepo({
      path: project?.repoPath ?? body.repoPath,
      baseBranch: body.baseBranch,
    });
    if (resolved.kind === "invalid") {
      throw new ApiRouteError({ status: 400, code: "repo_invalid", message: resolved.message });
    }
    const treeHarness = body.harness ?? project?.harness ?? harnessId;
    const projectId = project?.projectId ?? body.projectId ?? null;
    const taskId = body.task?.from === "existing" ? body.task.taskId : undefined;
    const tasks = tasksOf?.();
    if (body.task !== undefined && tasks === undefined) {
      throw failureError({ kind: "error", code: "not_found", message: "This server has no tasks" });
    }
    if (taskId !== undefined) {
      // Before the head gets a session and a worktree. The take below checks again.
      const refused = tasks?.checkTake({ taskId, projectId: projectId ?? undefined }) ?? null;
      if (refused !== null) throw failureError(refused);
    }
    const task = taskId === undefined ? undefined : tasks?.store.get(taskId);
    const title = titleFrom(body, task);
    const isUnnamed = body.title === undefined && task === undefined;
    const model = body.settings?.model ?? project?.model;
    const thinkingLevel = body.settings?.thinkingLevel;
    const mode = project?.mode ?? headMode;
    const headId = randomUUID();
    const newTaskKind = body.task?.from === "new" ? body.task.kind : null;
    const started = await sessions.startHead({
      id: headId,
      title,
      harness: treeHarness,
      repo: resolved.repo,
      mode,
      ...(model === undefined ? {} : { model }),
      ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
      ...(newTaskKind === null ? {} : { startInstructions: taskStartInstructions(newTaskKind) }),
    });
    if (!started.ok) {
      const { kind, message } = started.error;
      throw kind === "harness_unavailable"
        ? new ApiRouteError({ status: 503, code: kind, message })
        : new ApiRouteError({ status: 500, code: "internal", message });
    }
    const { sessionId, harness, worktreePath } = started.value;
    const parts = firstMessageParts(body, task);
    const createdAt = now();
    const write = () =>
      records.createTree({
        tree: {
          harness: treeHarness,
          projectId,
          repo: resolved.repo,
          title,
          createdAt,
        },
        head: {
          id: headId,
          title,
          hasPlaceholderTitle: isUnnamed && body.message !== undefined,
          mode,
          lifecycle: "active",
          worktreePath,
          sessionId,
          newTaskKind,
          createdAt,
          runSettings: {
            ...(model === undefined ? {} : { model }),
            ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
          },
        },
      });
    const writeAndTake = (service: Pick<TaskService, "takeOnCreate">, id: string) => {
      // In a batch: the tree's listeners hear of it once the take has committed too.
      const taken = records.batch(() =>
        service.takeOnCreate({
          taskId: id,
          projectId: projectId ?? undefined,
          create(_task, take) {
            const written = write();
            take(written.head.id);
            return written;
          },
        }),
      );
      if (taken.kind === "error") throw failureError(taken);
      return taken.result;
    };
    const writeTree = async () => {
      try {
        return tasks === undefined || taskId === undefined ? write() : writeAndTake(tasks, taskId);
      } catch (error) {
        // Another thread can take the task while the head starts. The caller gets that error, also
        // when the cleanup fails.
        await sessions.discardHead({ sessionId, harness, worktreePath, repo: resolved.repo });
        throw error;
      }
    };
    const { tree } = await writeTree();
    let isCommand = false;
    if (parts !== undefined) {
      const delivered = await harness.deliver({
        sessionId,
        requestId: RequestIdSchema.parse(`${CREATE_TREE_ROUTE}:${body.requestId}`),
        parts,
        whenBusy: "followUp",
      });
      if (!delivered.ok) {
        throw new ApiRouteError({
          status: 500,
          code: "internal",
          message: `the new head's session ${sessionId} is gone`,
        });
      }
      isCommand = delivered.value.kind === "handled";
      const patch = { ...(isCommand ? {} : { messageCount: 1 }), lastActivityAt: now() };
      records.updateThread({ id: tree.id, patch });
    }
    if (isUnnamed && body.message !== undefined && !isCommand) {
      nameThread({ threadId: tree.id, message: body.message });
    }
    const summary = await readModel.treeSummary(tree.id);
    if (summary === undefined) throw new Error(`tree ${tree.id} vanished after create`);
    const response: CreateTreeResponse = { tree: summary };
    replays.save({ route: CREATE_TREE_ROUTE, requestId: body.requestId, response });
    return response;
  }

  return (body) => {
    const current = running.get(body.requestId);
    if (current !== undefined) return current;
    const started = create(body).finally(() => running.delete(body.requestId));
    running.set(body.requestId, started);
    return started;
  };
}
