/**
 * Create a root (FR-1): one HEAD thread, i.e. a new ownerless conversation whose creating commit
 * also writes its `canopy.threads` row, the `requestId` record, and the optional first message
 * (`Harness.createConversation` with `init`, `pi-durable/dist/harness/types.d.ts:577-583`).
 */
import { realpath } from "node:fs/promises";
import type { Context } from "@earendil-works/chord/context";
import type { Harness } from "@earendil-works/pi-durable";
import type { CreateRootRequest } from "@pi-canopy/shared/api/endpoints";
import type { Project } from "@pi-canopy/shared/projects/project";
import { applyRunSettingsPatch } from "@pi-canopy/shared/threads/run-settings";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import type { ThreadProjection } from "./views/projection";
import { firstLineTitle } from "./first-line-title";
import { resolveRepo } from "./repo";
import type { NameThread } from "./title/thread-namer";
import { PendingFirstMessages, RootRequests, ThreadDocs } from "./thread-docs";

export type CreateRootResult =
  | { readonly kind: "created"; readonly rootId: string }
  /** The same `requestId` already created this root; nothing new was written. */
  | { readonly kind: "existing"; readonly rootId: string }
  | { readonly kind: "repo_invalid"; readonly message: string };

/** The project registry as root creation reads it (the projects feature's `ProjectService`). */
export type RootProjects = {
  /** Live or removed. */
  get(id: string): Project | undefined;
  /** The live project whose path is `repoPath` (after realpath). */
  forPath(repoPath: string): Promise<Project | undefined>;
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
}: {
  harness: Harness;
  projection: ThreadProjection;
  context: Context;
  now?: () => number;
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

    const conversation = await harness.createConversation(
      {
        ownership: { kind: "ownerless" },
        init: async (tx, conversationId) => {
          const threadId = String(conversationId);
          const row: ThreadDoc = {
            kind: "head",
            title: input.title ?? firstLineTitle(input.message ?? ""),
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
            repo: check.repo,
            ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
            ...(input.system === undefined ? {} : { system: input.system }),
            // The composer's picks, stored as root overrides before the first message runs.
            ...(input.settings === undefined
              ? {}
              : { settings: applyRunSettingsPatch(undefined, input.settings) }),
          };
          await tx.doc(ThreadDocs, threadId, row);
          await tx.doc(RootRequests, input.requestId, { threadId });
          if (input.message !== undefined) {
            await tx.doc(PendingFirstMessages, threadId, {
              requestId: input.requestId,
              text: input.message,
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
    const rootId = String(conversation.id);
    if (input.title === undefined && input.message !== undefined) {
      nameThread?.({ threadId: rootId, text: input.message });
    }
    return { kind: "created", rootId };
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
