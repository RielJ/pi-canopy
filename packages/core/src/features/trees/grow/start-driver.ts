/**
 * `POST /projects/:id/improve`: a new driver, the discuss node that plans one feature with the user.
 * A project's drivers sit side by side in its Improve tree, made on the first start. That tree's
 * head only holds them: it never gets a session, and no driver reports to it.
 *
 * The driver is saved before its first message goes out. When the message cannot be delivered, the
 * request fails and its repeat sends the message to the same driver.
 */
import { randomUUID } from "node:crypto";
import type { StartProjectImproveRequest } from "@pi-canopy/shared/grow/grow";
import type { HarnessId } from "@pi-canopy/shared/harness";
import type { ProjectId, ThreadId } from "@pi-canopy/shared/keys";
import {
  type CreatedThreadResponse,
  CreatedThreadResponseSchema,
} from "@pi-canopy/shared/threads/thread-requests";
import { ApiRouteError } from "@/app/errors";
import { failureError } from "@/features/tasks/task-errors";
import type { TaskService } from "@/features/tasks/task-service";
import { notFound } from "../cards/answer-card";
import type { ResolveTreeProject } from "../create/create-tree";
import type { RequestReplays } from "../create/request-replays";
import type { ResolveRepo } from "../create/resolve-repo";
import type { NodeMessages } from "../messages/send-message";
import type { ThreadRecord, ThreadRecords, TreeRecord } from "../records/thread-records";
import type { NameThread } from "../titles/name-thread";
import { firstLineTitle } from "../titles/thread-title";

const START_ROUTE = "POST /projects/:id/improve";
/** The driver a request made, saved with the driver. */
const DRIVER_KEY = "improve driver";

const IMPROVE_TITLE = "Grow";

export type StartDriver = (args: {
  readonly projectId: ProjectId;
  readonly body: StartProjectImproveRequest;
}) => Promise<CreatedThreadResponse>;

export function createStartDriver({
  records,
  replays,
  resolveProject,
  resolveRepo,
  harness,
  messages,
  nameThread,
  tasks: tasksOf,
  now = Date.now,
}: {
  records: ThreadRecords;
  replays: RequestReplays;
  /** Absent: the server has no projects, so nothing can start. */
  resolveProject?: ResolveTreeProject | undefined;
  resolveRepo: ResolveRepo;
  /** The Improve tree's harness when its project names none. */
  harness: HarnessId;
  messages: Pick<NodeMessages, "send">;
  nameThread: NameThread;
  /** Absent: a driver cannot start on a task. */
  tasks?: (() => Pick<TaskService, "takeOnCreate">) | undefined;
  now?: () => number;
}): StartDriver {
  /** Requests that are still being answered, so a repeat does not send twice. */
  const running = new Map<string, Promise<CreatedThreadResponse>>();

  const improveTree = (projectId: ProjectId): TreeRecord | undefined =>
    records.listTrees({ projectId }).find((tree) => tree.system === "improve");

  async function createDriver(
    projectId: ProjectId,
    { requestId, text, settings = {}, taskId }: StartProjectImproveRequest,
  ): Promise<ThreadId> {
    const project = await resolveProject?.({ projectId });
    if (project === undefined) throw notFound(`No project ${projectId}`);
    const resolved = await resolveRepo({ path: project.repoPath, baseBranch: undefined });
    if (resolved.kind === "invalid") {
      throw new ApiRouteError({ status: 400, code: "repo_invalid", message: resolved.message });
    }
    const model = settings.model ?? project.model;

    /** Looks the tree up in the transaction that uses it, so two first starts share one. */
    const write = (): ThreadRecord => {
      const createdAt = now();
      const tree =
        improveTree(projectId) ??
        records.createTree({
          tree: {
            harness: project.harness ?? harness,
            projectId,
            repo: resolved.repo,
            title: IMPROVE_TITLE,
            system: "improve",
            createdAt,
          },
          head: { id: randomUUID(), title: IMPROVE_TITLE, mode: "discuss", createdAt },
        }).tree;
      const driver = records.createThread({
        id: randomUUID(),
        treeId: tree.id,
        parentId: tree.id,
        kind: "fork",
        title: firstLineTitle(text),
        hasPlaceholderTitle: true,
        mode: "discuss",
        role: "driver",
        runSettings: { ...settings, ...(model === undefined ? {} : { model }) },
        // Without a task to take, it is told to find or file one.
        newTaskKind: taskId === undefined ? "feature" : null,
        createdAt,
      });
      replays.save({ route: DRIVER_KEY, requestId, response: { threadId: driver.id } });
      return driver;
    };

    if (taskId === undefined) return records.batch(write).id;
    const tasks = tasksOf?.();
    if (tasks === undefined) {
      throw failureError({ kind: "error", code: "not_found", message: "This server has no tasks" });
    }
    const taken = records.batch(() =>
      tasks.takeOnCreate({
        taskId,
        projectId,
        create(_task, take) {
          const driver = write();
          take(driver.id);
          return driver;
        },
      }),
    );
    if (taken.kind === "error") throw failureError(taken);
    return taken.result.id;
  }

  async function start(
    projectId: ProjectId,
    body: StartProjectImproveRequest,
  ): Promise<CreatedThreadResponse> {
    const { requestId, text, images } = body;
    const find = (route: string) =>
      replays.find({ route, requestId, schema: CreatedThreadResponseSchema });
    const answered = find(START_ROUTE);
    if (answered !== undefined) return answered;
    const response = find(DRIVER_KEY) ?? { threadId: await createDriver(projectId, body) };
    await messages.send(response.threadId, {
      requestId,
      text,
      mode: "discuss",
      ...(images === undefined ? {} : { images }),
    });
    replays.save({ route: START_ROUTE, requestId, response });
    nameThread({ threadId: response.threadId, message: text });
    return response;
  }

  return ({ projectId, body }) => {
    const current = running.get(body.requestId);
    if (current !== undefined) return current;
    const started = start(projectId, body).finally(() => running.delete(body.requestId));
    running.set(body.requestId, started);
    return started;
  };
}
