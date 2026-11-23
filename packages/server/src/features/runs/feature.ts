/**
 * The runs server feature (slice M1.6): what a discuss run can use, and the routes that start and
 * stop runs.
 *
 * Harness contribution (spec §6.4):
 * - the `context-economy` extension (filters, caveman and condensed-milk sections, `recall`);
 * - the `canopy` extension: the discuss tools (`read`, `ls`, `grep`, `run`; FR-17, §12.2),
 *   `ask_user` (§12.3), and the `canopy.context` section (FR-19);
 * - `conversationCreated`: a new top-level conversation gets the default model
 *   (`settings.json`, spec §6.5) and `maxTurns` 30 (§6.9). Forks and task-owned conversations keep
 *   what they inherit (`AgentState.maxTurns`, pi-durable `dist/harness/types.d.ts:515-519`).
 *
 * Sections render in extension order, then `instructions` (`Agent.sections`,
 * `dist/harness/types.d.ts:551-575`). The constant context-economy sections come first so the
 * cached prompt prefix stays the same when a thread is renamed.
 *
 * Routes: `POST /threads/:id/messages` and `POST /threads/:id/abort` (spec §5.4).
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type AgentChange, configure, defineExtension } from "@earendil-works/pi-durable";
import { zValidator } from "@hono/zod-validator";
import { apiRoutes, type AckResponse, type NeedsYouMode } from "@pi-canopy/shared";
import type { z } from "zod";
import { apiErrorResponse } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import type { ModelConfig } from "@/features/models";
import { type CavemanMode, createContextEconomy } from "@/features/context-economy";
import type { ThreadProjection } from "@/features/threads";
import { createAskUserTool } from "./ask-user";
import { defaultCavemanConfigPath, loadCavemanMode } from "./caveman-config";
import { createCanopyContextSection, siblingsFromProjection } from "./canopy-context";
import { createMessageService, type MessageService, type SendResult } from "./messages";
import { createRunTracker, type RunTracker } from "./run-tracker";
import {
  createDiscussTools,
  type CommitSha,
  createScratchWorktrees,
  type DiscussTarget,
  resolveCommit,
  type RunAllowlist,
} from "./tools";

export const CANOPY_EXTENSION = "canopy";

/** Spend cap for a discuss run (spec §6.9). */
export const DISCUSS_MAX_TURNS = 30;

export type RunsFeatureOptions = {
  /** The threads feature, listed before this one: its projection is read in `routes`. */
  readonly threads: { projection(): ThreadProjection };
  /** The global Needs-you mode (§12.3). Default `ask_user`. */
  readonly needsYouMode?: () => NeedsYouMode;
  /** caveman-milk mode. Default: read from `cavemanConfigPath`. */
  readonly cavemanMode?: CavemanMode;
  /** Default `~/.config/caveman-milk-pi.json`. */
  readonly cavemanConfigPath?: string;
  /**
   * The root's configured test and typecheck commands for `run` (§12.2). No root has any yet, so
   * the default allows git read commands and `rg` only.
   */
  readonly allowlistFor?: (root: {
    readonly rootId: string;
    readonly repoPath: string;
  }) => RunAllowlist;
};

const NO_COMMANDS: RunAllowlist = { commands: [] };

/** The agent settings of a new top-level thread: the default model (§6.5) and the turn cap (§6.9). */
function threadDefaults(modelConfig: ModelConfig): AgentChange {
  const model = modelConfig.defaultModel;
  return {
    maxTurns: DISCUSS_MAX_TURNS,
    ...(model === undefined ? {} : { model: { provider: model.provider, modelId: model.id } }),
  };
}

function badRequest(error: z.core.$ZodError): Response {
  const issue = error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : `${issue.path.join(".")}: `;
  return apiErrorResponse({
    status: 400,
    code: "bad_request",
    message: `${where}${issue?.message ?? "invalid request"}`,
  });
}

function failure(result: Exclude<SendResult, { kind: "accepted" }>): Response {
  switch (result.kind) {
    case "not_found":
      return apiErrorResponse({ status: 404, code: "not_found", message: "No such thread" });
    case "conflict":
      return apiErrorResponse({ status: 409, code: "conflict", message: result.message });
    default: {
      const exhaustive: never = result;
      return exhaustive;
    }
  }
}

export function createRunsFeature(options: RunsFeatureOptions): ServerFeature {
  const context = BACKGROUND_CONTEXT;
  const needsYouMode = options.needsYouMode ?? (() => "ask_user");
  const allowlistFor = options.allowlistFor ?? (() => NO_COMMANDS);

  // Tools of a resumed run can execute before `routes` runs (`createServer` resumes the Harness
  // first), so they wait for the projection here.
  let provideProjection: (projection: ThreadProjection) => void = () => undefined;
  const projectionReady = new Promise<ThreadProjection>((resolve) => {
    provideProjection = resolve;
  });
  let tracker: RunTracker | undefined;
  let unsubscribe: (() => void) | undefined;

  // Roots store `baseSha` short (`git rev-parse --short`); the tools need the full id. A root's
  // repo never changes, so each lookup runs git once.
  const fullShas = new Map<string, Promise<CommitSha | undefined>>();
  function fullSha(repoPath: string, baseSha: string): Promise<CommitSha | undefined> {
    const key = `${repoPath}\0${baseSha}`;
    let found = fullShas.get(key);
    if (found === undefined) {
      found = resolveCommit(repoPath, baseSha, context);
      fullShas.set(key, found);
      found.then(
        (sha) => sha === undefined && fullShas.delete(key),
        () => fullShas.delete(key),
      );
    }
    return found;
  }

  async function resolveTarget({
    conversationId,
  }: {
    conversationId: number;
  }): Promise<DiscussTarget | undefined> {
    const projection = await projectionReady;
    await projection.ready();
    const thread = projection.thread(String(conversationId));
    if (thread === undefined || thread.doc.deletedAt !== undefined) return undefined;
    const repo = projection.thread(thread.doc.rootId)?.doc.repo;
    if (repo === undefined) return undefined;
    const commit = await fullSha(repo.path, repo.baseSha);
    if (commit === undefined) return undefined;
    return {
      repoPath: repo.path,
      commit,
      rootId: thread.doc.rootId,
      threadId: thread.id,
      allowlist: allowlistFor({ rootId: thread.doc.rootId, repoPath: repo.path }),
    };
  }

  return {
    name: "runs",
    async harness({ paths, modelConfig }) {
      const mode =
        options.cavemanMode ??
        (await loadCavemanMode(options.cavemanConfigPath ?? defaultCavemanConfigPath()));
      const economy = createContextEconomy({ dataDir: paths.dataDir, mode });
      const discussTools = createDiscussTools({
        resolveTarget,
        worktrees: createScratchWorktrees({ dataDir: paths.dataDir }),
      });
      const canopy = defineExtension({
        name: CANOPY_EXTENSION,
        tools: [...discussTools, createAskUserTool()],
        // The projection exists once `routes` ran; sections render only after that.
        sections: [
          createCanopyContextSection((threadId, thread) =>
            siblingsFromProjection(options.threads.projection(), threadId, thread),
          ),
        ],
      });
      return {
        extensions: [economy.extension, canopy],
        conversationCreated: async (tx, conversation) => {
          if (conversation.parent !== undefined || conversation.owner !== undefined) return;
          await configure(tx, conversation.id, threadDefaults(modelConfig));
        },
      };
    },
    routes({ api, harness, models, modelConfig, log }) {
      const projection = options.threads.projection();
      provideProjection(projection);
      const runTracker = createRunTracker({ harness, projection, needsYouMode, log, context });
      tracker = runTracker;
      projection.setRuntimeSource(runTracker.runtime);
      const messages: MessageService = createMessageService({
        harness,
        projection,
        models,
        log,
        context,
        threadDefaults: () => threadDefaults(modelConfig),
      });

      // First messages (FR-1): each thread is checked once, at boot or when it first appears.
      const checked = new Set<string>();
      const checkFirstMessage = (threadId: string): void => {
        if (checked.has(threadId)) return;
        checked.add(threadId);
        messages.sendPendingFirstMessage(threadId).catch((err: unknown) => {
          checked.delete(threadId);
          log.error({ err, threadId }, "could not send the first message");
        });
      };
      unsubscribe = projection.subscribe((change) => {
        if (change.kind === "upsert") checkFirstMessage(change.threadId);
      });
      projection
        .ready()
        .then(() => {
          for (const thread of projection.threads()) {
            if (thread.doc.deletedAt === undefined) checkFirstMessage(thread.id);
          }
        })
        .catch((err: unknown) => log.error({ err }, "first-message scan failed"));

      api.post(
        apiRoutes.sendMessage.path,
        zValidator("param", apiRoutes.sendMessage.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("json", apiRoutes.sendMessage.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const { id } = c.req.valid("param");
          const body = c.req.valid("json");
          if (body.mode === "build") {
            return apiErrorResponse({
              status: 400,
              code: "bad_request",
              message: "Build mode is not available yet; send in discuss mode",
            });
          }
          const result = await messages.send(id, {
            requestId: body.requestId,
            text: body.text,
            ...(body.images === undefined ? {} : { images: body.images }),
          });
          if (result.kind !== "accepted") return failure(result);
          return c.json({ ok: true } satisfies AckResponse, 202);
        },
      );

      api.post(
        apiRoutes.abort.path,
        zValidator("param", apiRoutes.abort.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("json", apiRoutes.abort.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const { id } = c.req.valid("param");
          const result = await messages.abort(id);
          if (result.kind !== "accepted") return failure(result);
          return c.json({ ok: true } satisfies AckResponse);
        },
      );
    },
    close() {
      unsubscribe?.();
      tracker?.stop();
    },
  };
}
