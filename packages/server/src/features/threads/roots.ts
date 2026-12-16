/**
 * Create a root (FR-1): one HEAD thread, i.e. a new ownerless conversation whose creating commit
 * also writes its `canopy.threads` row, the `requestId` record, and the optional first message
 * (`Harness.createConversation` with `init`, `pi-durable/dist/harness/types.d.ts:577-583`).
 */
import { agentRole } from "@pi-canopy/shared/threads/thread-role";
import { applyAgentFor } from "@/features/runs/agent-for";
import { realpath } from "node:fs/promises";
import type { Context } from "@earendil-works/chord/context";
import type { Harness, Tx } from "@earendil-works/pi-durable";
import type { CreateRootRequest } from "@pi-canopy/shared/api/endpoints";
import type { Project } from "@pi-canopy/shared/projects/project";
import type { Task } from "@pi-canopy/shared/tasks/task";
import { applyRunSettingsPatch } from "@pi-canopy/shared/threads/run-settings";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { ThreadProjection } from "./views/projection";
import { firstLineTitle } from "./first-line-title";
import { resolveRepo } from "./repo";
import type { NameThread } from "./title/thread-namer";
import {
  PendingFirstMessages,
  RootRequests,
  type StoredThreadDoc,
  ThreadDocs,
} from "./thread-docs";

export type CreateRootResult =
  | { readonly kind: "created"; readonly rootId: string }
  /** The same `requestId` already created this root; nothing new was written. */
  | { readonly kind: "existing"; readonly rootId: string }
  | { readonly kind: "repo_invalid"; readonly message: string }
  /** FR-T3: the `existing` task cannot be taken; no root was created. */
  | {
      readonly kind: "task_refused";
      readonly code: "not_found" | "task_taken" | "conflict";
      readonly message: string;
    };

/** The task a root starts on, as the first message shows it. */
export type RootTask = Pick<Task, "slug" | "kind" | "title" | "body">;

/**
 * The tasks feature as root creation uses it (FR-R9): check that a task can be taken, then run
 * `create`, whose commit calls `take` to mark the task taken by the new root. A refusal runs
 * nothing; a `create` that throws takes nothing.
 */
export type RootTasks = {
  takeOnCreate<R>(input: {
    taskId: string;
    projectId: string | undefined;
    create: (task: RootTask, take: (tx: Tx, threadId: string) => Promise<void>) => Promise<R>;
  }): Promise<
    | { readonly kind: "ok"; readonly result: R }
    | {
        readonly kind: "error";
        /** `not_found`, `task_taken` or `task_closed` (Done or Dropped); others map to `conflict`. */
        readonly code: string;
        readonly message: string;
      }
  >;
};

function refusalCode(code: string): "not_found" | "task_taken" | "conflict" {
  if (code === "not_found") return "not_found";
  if (code === "task_taken") return "task_taken";
  return "conflict";
}

/**
 * FR-R9: the first message of a root started on an existing task. The task context comes first,
 * then the user's text; with no user text, the context alone.
 */
export function taskFirstMessage(task: RootTask, text: string | undefined): string {
  const parts = [`Task ${task.slug} (${task.kind}): ${task.title}`];
  if (task.body.trim() !== "") parts.push(task.body);
  if (text !== undefined && text.trim() !== "") parts.push(text);
  return parts.join("\n\n");
}

/** The project registry as root creation reads it (the projects feature's `ProjectService`). */
export type RootProjects = {
  /** Live or removed. */
  get(id: string): Project | undefined;
  /** The live project whose path is `repoPath` (after realpath). */
  forPath(repoPath: string): Promise<Project | undefined>;
};

/**
 * Starts a plain root on the pi engine when the project's setting says so (option1-rewrite.md
 * S41: "new trees run on"). The pi-trees feature implements it.
 */
export type PiRootStarter = {
  runsOnPi(projectId: string): boolean;
  /**
   * Writes a pi tree whose HEAD (a `plain_root`) gets `message` as its first prompt, and returns
   * the HEAD's id, which is the root id. Absent `message`: the HEAD waits for the user.
   */
  start(input: {
    readonly projectId: string;
    readonly title: string;
    readonly message: string | undefined;
    readonly repo: NonNullable<ThreadDoc["repo"]>;
  }): string;
};

/** `system` marks the one Improve root (W13.1); `POST /roots` never sets it. */
export type CreateRootInput = CreateRootRequest & { readonly system?: "improve" };

export type RootService = {
  createRoot(input: CreateRootInput): Promise<CreateRootResult>;
};

export type RootProjectCheck =
  | { readonly kind: "ok"; readonly projectId: string }
  /** `projectId` names no live project. */
  | { readonly kind: "project_not_found"; readonly message: string }
  /** `repoPath` is not the path of the named project, or of any project. */
  | { readonly kind: "outside_project"; readonly message: string };

/**
 * FR-P3: the project of a `POST /roots` request, by `projectId` or else by `repoPath`. The root
 * path must equal the project path after realpath.
 */
export async function checkRootProject(
  projects: RootProjects,
  input: Pick<CreateRootRequest, "projectId" | "repoPath">,
): Promise<RootProjectCheck> {
  if (input.projectId === undefined) {
    const project = await projects.forPath(input.repoPath);
    if (project !== undefined) return { kind: "ok", projectId: project.id };
    return {
      kind: "outside_project",
      message: `${input.repoPath} is not a project; add it as a project first`,
    };
  }
  const project = projects.get(input.projectId);
  if (project === undefined || project.removedAt !== undefined) {
    return { kind: "project_not_found", message: `No project ${input.projectId}` };
  }
  const path = await realpath(input.repoPath).catch(() => input.repoPath);
  if (path !== project.path) {
    return {
      kind: "outside_project",
      message: `${input.repoPath} is outside project ${project.name} (${project.path})`,
    };
  }
  return { kind: "ok", projectId: project.id };
}

export function createRootService({
  harness,
  projection,
  context,
  now = Date.now,
  nameThread,
  tasks,
  pi,
}: {
  harness: Harness;
  projection: ThreadProjection;
  context: Context;
  now?: () => number;
  /** Absent, or a project on Durable: every root is a Durable conversation. */
  pi?: () => PiRootStarter | undefined;
  /** Absent: a request with `task.from === "existing"` is refused as `not_found`. */
  tasks?: () => RootTasks | undefined;
  /**
   * Starts a model-written title for a root created without one (not awaited). Absent: the
   * placeholder stays.
   */
  nameThread?: NameThread | undefined;
}): RootService {
  async function createOnce(input: CreateRootInput): Promise<CreateRootResult> {
    const earlier = await harness.snapshot(RootRequests, input.requestId, context);
    if (earlier !== undefined) return { kind: "existing", rootId: earlier.threadId };

    const check = await resolveRepo({ repoPath: input.repoPath, baseBranch: input.baseBranch });
    if (check.kind === "invalid") return { kind: "repo_invalid", message: check.message };

    if (input.task?.from === "existing") {
      const service = tasks?.();
      if (service === undefined) {
        return { kind: "task_refused", code: "not_found", message: "Tasks are not available" };
      }
      const taken = await service.takeOnCreate({
        taskId: input.task.taskId,
        projectId: input.projectId,
        create: (task, take) =>
          create(input, check.repo, {
            title: input.title ?? task.title,
            message: taskFirstMessage(task, input.message),
            onCreate: take,
          }),
      });
      if (taken.kind === "ok") return taken.result;
      return {
        kind: "task_refused",
        code: refusalCode(taken.code),
        message: taken.message,
      };
    }

    const title = input.title ?? firstLineTitle(input.message ?? "");
    const starter = pi?.();
    // Images, run settings and tasks have no pi path yet, so such a root stays on Durable.
    if (
      starter !== undefined &&
      input.projectId !== undefined &&
      input.system === undefined &&
      input.task === undefined &&
      (input.images ?? []).length === 0 &&
      input.settings === undefined &&
      starter.runsOnPi(input.projectId)
    ) {
      const rootId = starter.start({
        projectId: input.projectId,
        title,
        message: input.message,
        repo: check.repo,
      });
      // A crash before this commit leaves the tree without its record; a retry starts another.
      await harness.commit(async (tx) => {
        await tx.doc(RootRequests, input.requestId, { threadId: rootId });
      }, context);
      return { kind: "created", rootId };
    }

    const result = await create(input, check.repo, { title, message: input.message });
    if (input.title === undefined && input.message !== undefined) {
      nameThread?.({ threadId: result.rootId, text: input.message });
    }
    return result;
  }

  async function create(
    input: CreateRootInput,
    repo: ThreadDoc["repo"],
    first: {
      title: string;
      message: string | undefined;
      /** Runs in the creating commit (FR-R9: the take). */
      onCreate?: (tx: Tx, threadId: string) => Promise<void>;
    },
  ): Promise<{ readonly kind: "created"; readonly rootId: string }> {
    const taskId = input.task?.from === "existing" ? input.task.taskId : undefined;
    const taskStart = input.task?.from === "new" ? input.task.kind : undefined;
    const conversation = await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        init: async (tx, conversationId) => {
          const threadId = String(conversationId);
          const row: StoredThreadDoc = {
            kind: "head",
            title: first.title,
            rootId: threadId,
            parentId: null,
            forkGroupId: null,
            anchorEntryId: null,
            brief: null,
            mode: "discuss",
            lifecycle: "active",
            archived: false,
            dependsOn: [],
            summary: null,
            dropReason: null,
            createdAt: now(),
            repo,
            ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
            ...(input.system === undefined ? {} : { system: input.system }),
            // The composer's picks, stored as root overrides before the first message runs.
            ...(input.settings === undefined
              ? {}
              : { settings: applyRunSettingsPatch(undefined, input.settings) }),
            ...(taskId === undefined ? {} : { taskId }),
            ...(taskStart === undefined ? {} : { taskStart }),
          };
          await tx.doc(ThreadDocs, threadId, row);
          // Tree-roles FR-T3: a new root selects its role's tools from the first request.
          await applyAgentFor(tx, conversationId, {
            ...agentRole(row, (id) => (id === threadId ? row : undefined)),
          });
          await tx.doc(RootRequests, input.requestId, { threadId });
          await first.onCreate?.(tx, threadId);
          if (first.message !== undefined) {
            await tx.doc(PendingFirstMessages, threadId, {
              requestId: input.requestId,
              text: first.message,
              ...(input.images === undefined || input.images.length === 0
                ? {}
                : { images: [...input.images] }),
            });
          }
        },
      },
      context,
    );
    await projection.track(conversation.id);
    return { kind: "created", rootId: String(conversation.id) };
  }

  // One create at a time: the `requestId` check and the create must not interleave. This process is
  // the only writer of its harness.sqlite, so an in-process queue is enough.
  let queue: Promise<unknown> = Promise.resolve();
  return {
    createRoot(input) {
      const run = queue.then(() => createOnce(input));
      queue = run.catch(() => undefined);
      return run;
    },
  };
}
