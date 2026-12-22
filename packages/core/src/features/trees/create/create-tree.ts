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
import type { UserPart } from "@pi-canopy/shared/transcript/transcript-parts";
import { ApiRouteError } from "@/app/errors";
import { RequestIdSchema } from "@/features/harness/port/ids";
import type { ReadModel } from "../read-model/read-model";
import type { ThreadRecords } from "../records/thread-records";
import type { NodeSessions } from "../sessions/node-sessions";
import type { NameTree } from "../titles/name-tree";
import { firstLineTitle } from "../titles/thread-title";
import type { RequestReplays } from "./request-replays";
import type { ResolveRepo } from "./resolve-repo";

/** The replay key's route part. */
export const CREATE_TREE_ROUTE = "POST /roots";

const UNTITLED = "Untitled";

function titleFrom(body: CreateRootRequest): string {
  if (body.title !== undefined) return body.title;
  return firstLineTitle(body.message ?? "") || UNTITLED;
}

function firstMessageParts(body: CreateRootRequest): UserPart[] | undefined {
  if (body.message === undefined) return undefined;
  const images = (body.images ?? []).map((image): UserPart => ({
    type: "image",
    mimeType: image.mimeType,
    data: image.data,
  }));
  return [{ type: "text", markdown: body.message }, ...images];
}

/**
 * The project a new tree belongs to, with what its trees start with when the request does not say.
 * Throws an `ApiRouteError` when the request fits no project.
 */
export type ResolveTreeProject = (
  request: Pick<CreateRootRequest, "projectId" | "repoPath">,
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
  nameTree,
  resolveProject,
  now = Date.now,
}: {
  records: ThreadRecords;
  readModel: ReadModel;
  replays: RequestReplays;
  resolveRepo: ResolveRepo;
  /** The harness a new tree runs on when neither the request nor the project names one. */
  harness: HarnessId;
  sessions: Pick<NodeSessions, "startHead">;
  /** The head's mode. A `build` head's session cwd is its worktree. Default `discuss`. */
  headMode?: ThreadMode;
  /** Gives a tree that was sent without a title a better one than its first line, later. */
  nameTree: NameTree;
  /** Absent: a tree has the project its request names, unchecked. */
  resolveProject?: ResolveTreeProject;
  now?: () => number;
}): CreateTree {
  return async (body) => {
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
    const model = body.settings?.model ?? project?.model;
    const thinkingLevel = body.settings?.thinkingLevel;
    const mode = project?.mode ?? headMode;
    const headId = randomUUID();
    const started = await sessions.startHead({
      id: headId,
      title: titleFrom(body),
      harness: treeHarness,
      repo: resolved.repo,
      mode,
      ...(model === undefined ? {} : { model }),
      ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
    });
    if (!started.ok) {
      const { kind, message } = started.error;
      throw kind === "harness_unavailable"
        ? new ApiRouteError({ status: 503, code: kind, message })
        : new ApiRouteError({ status: 500, code: "internal", message });
    }
    const { sessionId, harness, worktreePath } = started.value;
    const parts = firstMessageParts(body);
    const createdAt = now();
    const { tree } = records.createTree({
      tree: {
        harness: treeHarness,
        projectId,
        repo: resolved.repo,
        title: titleFrom(body),
        createdAt,
      },
      head: {
        id: headId,
        title: titleFrom(body),
        hasPlaceholderTitle: body.title === undefined && body.message !== undefined,
        mode,
        lifecycle: "active",
        worktreePath,
        sessionId,
        createdAt,
        runSettings: {
          ...(model === undefined ? {} : { model }),
          ...(thinkingLevel === undefined ? {} : { thinkingLevel }),
        },
      },
    });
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
      records.updateThread({ id: tree.id, patch: { messageCount: 1, lastActivityAt: now() } });
    }
    if (body.title === undefined && body.message !== undefined) {
      nameTree({ treeId: tree.id, message: body.message });
    }
    const summary = await readModel.treeSummary(tree.id);
    if (summary === undefined) throw new Error(`tree ${tree.id} vanished after create`);
    const response: CreateTreeResponse = { tree: summary };
    replays.save({ route: CREATE_TREE_ROUTE, requestId: body.requestId, response });
    return response;
  };
}
