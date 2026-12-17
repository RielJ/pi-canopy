/**
 * `POST /roots`: a tree with its head thread, the head's harness session, and the optional first
 * message. A head that edits (`headMode: "build"`) runs in its own worktree on its own branch; a
 * Discuss head runs in the repo path.
 */
import { randomUUID } from "node:crypto";
import type { HarnessId } from "@pi-canopy/shared/harness";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import type { CreateRootRequest } from "@pi-canopy/shared/tree/tree-requests";
import {
  type CreateTreeResponse,
  CreateTreeResponseSchema,
} from "@pi-canopy/shared/tree/tree-routes";
import type { UserPart } from "@pi-canopy/shared/transcript/transcript-parts";
import { ApiRouteError } from "@/app/errors";
import { RequestIdSchema } from "@/features/harness/port/ids";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { ReadModel } from "../read-model/read-model";
import type { ThreadRecords } from "../records/thread-records";
import type { Worktrees } from "../worktrees/worktrees";
import type { RequestReplays } from "./request-replays";
import type { ResolveRepo } from "./resolve-repo";

/** The replay key's route part. */
export const CREATE_TREE_ROUTE = "POST /roots";

/** Placeholder until prompts are ported; the head's system prompt belongs to a later slice. */
const HEAD_SYSTEM_PROMPT = "You are the head of a pi-canopy tree.";

const UNTITLED = "Untitled";

function titleFrom(body: CreateRootRequest): string {
  if (body.title !== undefined) return body.title;
  const firstLine = body.message
    ?.split("\n")
    .map((line) => line.trim())
    .find((line) => line !== "");
  return firstLine ?? UNTITLED;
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

export type CreateTree = (body: CreateRootRequest) => Promise<CreateTreeResponse>;

export function createTreeHandler({
  records,
  registry,
  readModel,
  replays,
  resolveRepo,
  harness: harnessId,
  worktrees,
  headMode = "discuss",
  now = Date.now,
}: {
  records: ThreadRecords;
  registry: HarnessRegistry;
  readModel: ReadModel;
  replays: RequestReplays;
  resolveRepo: ResolveRepo;
  /** The harness a new tree runs on when the request names none. */
  harness: HarnessId;
  /** Needed when `headMode` is `build`. */
  worktrees?: Pick<Worktrees, "ensure">;
  /** The head's mode. A `build` head's session cwd is its worktree. Default `discuss`. */
  headMode?: ThreadMode;
  now?: () => number;
}): CreateTree {
  return async (body) => {
    const replay = replays.find({
      route: CREATE_TREE_ROUTE,
      requestId: body.requestId,
      schema: CreateTreeResponseSchema,
    });
    if (replay !== undefined) return replay;

    const resolved = await resolveRepo({ path: body.repoPath, baseBranch: body.baseBranch });
    if (resolved.kind === "invalid") {
      throw new ApiRouteError({ status: 400, code: "repo_invalid", message: resolved.message });
    }
    const treeHarness = body.harness ?? harnessId;
    const harness = registry.get(treeHarness);
    if (!harness.ok) {
      throw new ApiRouteError({
        status: 503,
        code: "harness_unavailable",
        message: `The ${treeHarness} harness is not registered on this server.`,
      });
    }
    const model = body.settings?.model;
    const headId = randomUUID();
    let cwd = resolved.repo.path;
    if (headMode === "build") {
      if (worktrees === undefined) throw new Error("a build head needs worktrees");
      const folder = await worktrees.ensure({
        threadId: headId,
        kind: "build",
        context: { treeId: headId, title: titleFrom(body), repo: resolved.repo },
      });
      if (folder.kind === "failed") {
        throw new ApiRouteError({ status: 500, code: "internal", message: folder.message });
      }
      cwd = folder.path;
    }
    const started = await harness.value.start({
      cwd,
      systemPrompt: HEAD_SYSTEM_PROMPT,
      tools: [],
      ...(model === undefined ? {} : { model }),
    });
    if (!started.ok) {
      throw new ApiRouteError({
        status: 503,
        code: "harness_unavailable",
        message: `${started.error.reason} ${started.error.fixHint}`,
      });
    }
    const sessionId = started.value;
    const parts = firstMessageParts(body);
    const createdAt = now();
    const { tree } = records.createTree({
      tree: {
        harness: treeHarness,
        projectId: body.projectId ?? null,
        repo: resolved.repo,
        title: titleFrom(body),
        createdAt,
      },
      head: {
        id: headId,
        title: titleFrom(body),
        mode: headMode,
        lifecycle: "active",
        ...(headMode === "build" ? { worktreePath: cwd } : {}),
        sessionId,
        createdAt,
        runSettings: {
          ...(model === undefined ? {} : { model }),
          ...(body.settings?.thinkingLevel === undefined
            ? {}
            : { thinkingLevel: body.settings.thinkingLevel }),
        },
      },
    });
    if (parts !== undefined) {
      const delivered = await harness.value.deliver({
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
    const summary = await readModel.treeSummary(tree.id);
    if (summary === undefined) throw new Error(`tree ${tree.id} vanished after create`);
    const response: CreateTreeResponse = { tree: summary };
    replays.save({ route: CREATE_TREE_ROUTE, requestId: body.requestId, response });
    return response;
  };
}
