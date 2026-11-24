/**
 * The threads server feature: `GET/POST /roots`, `GET /threads`, `PATCH /threads/:id`, and branch
 * creation (`POST /threads/:id/fork`, `/side-quest`, `/branches`; spec §5.4), the branch lifecycle
 * (`POST /threads/:id/complete`, `/drop`, `/forks/:groupId/cancel`), validated with the shared
 * `apiRoutes` schemas, served from the thread projection. Its harness extension `canopy-threads`
 * holds `write_summary` (FR-16) and `propose_threads` (FR-15).
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { defineExtension, type Harness } from "@earendil-works/pi-durable";
import { zValidator } from "@hono/zod-validator";
import {
  type AckResponse,
  apiRoutes,
  type CreatedThreadResponse,
  type CreateRootRequest,
  type CreateRootResponse,
  type ListRootsResponse,
  type ListThreadsResponse,
  type TrackerResponse,
  type PatchThreadResponse,
} from "@pi-canopy/shared/api/endpoints";
import {
  applyRunSettingsPatch,
  defaultRunSettingsView,
  type NeedsYouMode,
  type RunSettingsView,
} from "@pi-canopy/shared/threads/run-settings";
import {
  MODE_CHANGE_ENTRY_KIND,
  type ModeChangeEntryData,
} from "@pi-canopy/shared/threads/transcript-entries";
import type { z } from "zod";
import { apiErrorResponse } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import { createPlanStore, type PlanStore } from "@/features/plans/plan-store";
import { type BranchResult, type BranchService, createBranchService } from "./forks/branches";
import { checkDependsOn, dependsOnRejection } from "./dependencies";
import {
  createLifecycleService,
  type LifecycleResult,
  type LifecycleService,
} from "./lifecycle/lifecycle-service";
import { watchAutoComplete } from "./lifecycle/auto-complete-watch";
import { watchCompletions } from "./lifecycle/completion-watch";
import { watchSideQuestBriefs } from "./forks/side-quest-briefs";
import { createThreadProjection, type ThreadProjection } from "./views/projection";
import {
  createProposePlan,
  createProposeThreads,
  createProposeThreadsTool,
  type ProposeCheck,
  type ProposePlan,
  type ProposeThreads,
} from "./forks/propose-threads";
import { createPullService } from "./lifecycle/pull";
import { type ProjectPaths, refuseSendsWhilePathMissing } from "./lifecycle/project-path";
import { checkRootProject, createRootService, type RootProjects } from "./roots";
import {
  createSplitService,
  createSplitterExtension,
  createSplitThreadsTool,
  watchSplits,
} from "./forks/split";
import {
  type DefaultModels,
  effectiveSettings,
  type RunSettingsDefaults,
  runSettingsDefaults,
} from "./run-settings";
import { createSuggestTagsTool } from "./tags/suggest-tags";
import { editTags } from "./tags/tag-edits";
import { registerTagRoutes } from "./tags/tag-routes";
import { listTracker } from "./views/tracker";
import { ThreadDocs } from "./thread-docs";
import { chatListItem, listRoots, listThreads, rootSummary } from "./views/views";
import { createWriteSummaryTool } from "./write-summary";

/** The threads feature's harness extension (`write_summary`, `propose_threads`). */
export const THREADS_EXTENSION = "canopy-threads";

/** A `ServerFeature` that also hands its projection to later features (M1.6 runs, M1.7 sync). */
export type ThreadsFeature = ServerFeature & {
  /**
   * The projection. Available from this feature's `routes` hook on, so a feature listed after
   * `threads` may call it in its own `routes`; throws before that.
   */
  projection(): ThreadProjection;
  /**
   * A live thread's effective run settings (W10.3): its override, else its HEAD's, else its
   * project's default model, else the canopy global one, else the pi CLI default (F49).
   * Undefined for an unknown or deleted thread. Available from `routes` on, like `projection`.
   */
  settings(threadId: string): RunSettingsView | undefined;
  /**
   * Resolves once `settings` reflects every project and global settings change seen so far (the
   * default models are a snapshot of files). Await it before `settings` on a request path.
   */
  settingsSettled(): Promise<void>;
  /** The pending-plan store (W12) and branch service. Available from `routes` on, like `projection`. */
  plans(): PlanStore;
  branches(): BranchService;
};

export type ThreadsFeatureOptions = {
  /** The global Needs-you mode (§12.3). Default `ask_user`. */
  readonly needsYouMode?: () => NeedsYouMode;
  /**
   * The project registry `POST /roots` checks (FR-P3), read on each request. The server composes it
   * from the projects feature. When absent, roots are created without a project: only test
   * servers composed without the projects feature do that.
   */
  readonly projects?: () => RootProjects & ProjectPaths;
  /**
   * A caller-specific check of each `propose_threads` plan (FR-I4: the Improve driver's check),
   * read per call. Unwired: plans are not checked.
   */
  readonly proposeCheck?: () => ProposeCheck | undefined;
  /**
   * The project and canopy global default models (F49), under a root's own model setting. The
   * server composes it from the projects service. Unwired: only the pi CLI default applies.
   */
  readonly defaultModels?: DefaultModels;
};

function badRequest(error: z.core.$ZodError): Response {
  const issue = error.issues[0];
  const where = issue === undefined || issue.path.length === 0 ? "" : `${issue.path.join(".")}: `;
  return apiErrorResponse({
    status: 400,
    code: "bad_request",
    message: `${where}${issue?.message ?? "invalid request"}`,
  });
}

/** FR-1: a bad `repoPath` is `repo_invalid`, not a generic `bad_request`. */
function createRootInvalid(error: z.core.$ZodError): Response {
  const repoIssue = error.issues.find((issue) => issue.path[0] === "repoPath");
  if (repoIssue === undefined) return badRequest(error);
  return apiErrorResponse({ status: 400, code: "repo_invalid", message: repoIssue.message });
}

/**
 * FR-P3: the request with its checked `projectId`, or the refusal. Without a registry the request
 * passes unchanged.
 */
async function withRootProject(
  projects: RootProjects | undefined,
  input: CreateRootRequest,
): Promise<CreateRootRequest | Response> {
  if (projects === undefined) return input;
  const owner = await checkRootProject(projects, input);
  switch (owner.kind) {
    case "ok":
      return { ...input, projectId: owner.projectId };
    case "project_not_found":
      return apiErrorResponse({ status: 404, code: "not_found", message: owner.message });
    case "outside_project":
      return apiErrorResponse({ status: 400, code: "bad_request", message: owner.message });
    default: {
      const exhaustive: never = owner;
      return exhaustive;
    }
  }
}

/** A branch-creating result as a response: 201 for a new thread, 200 for a retried request. */
function branchResponse(result: BranchResult): Response {
  switch (result.kind) {
    case "created":
    case "existing":
      return Response.json({ threadId: result.threadId } satisfies CreatedThreadResponse, {
        status: result.kind === "created" ? 201 : 200,
      });
    case "not_found":
      return apiErrorResponse({ status: 404, code: "not_found", message: result.message });
    case "conflict":
      return apiErrorResponse({ status: 409, code: "conflict", message: result.message });
    case "bad_request":
      return apiErrorResponse({ status: 400, code: "bad_request", message: result.message });
    case "cycle":
      return apiErrorResponse({ status: 400, code: "cycle", message: result.message });
    default: {
      const exhaustive: never = result;
      return exhaustive;
    }
  }
}

/** A lifecycle result as a response: 200 `{ ok: true }` for a change or a retried request. */
function lifecycleResponse(result: LifecycleResult): Response {
  switch (result.kind) {
    case "changed":
    case "unchanged":
      return Response.json({ ok: true } satisfies AckResponse);
    case "not_found":
      return apiErrorResponse({ status: 404, code: "not_found", message: result.message });
    case "conflict":
      return apiErrorResponse({ status: 409, code: "conflict", message: result.message });
    default: {
      const exhaustive: never = result;
      return exhaustive;
    }
  }
}

export function createThreadsFeature(options: ThreadsFeatureOptions = {}): ThreadsFeature {
  const context = BACKGROUND_CONTEXT;
  const needsYouMode = options.needsYouMode ?? (() => "ask_user");
  /** The global level of the run settings; set by `routes`, which has the model config. */
  let globalSettings: () => RunSettingsView = defaultRunSettingsView;
  /** The level under a root's settings: `globalSettings` with the project's default model. */
  const defaults: RunSettingsDefaults = runSettingsDefaults({
    base: () => globalSettings(),
    defaultModels: options.defaultModels,
  });
  const settingsSettled = (): Promise<void> =>
    options.defaultModels?.settled() ?? Promise.resolve();
  let patchQueue: Promise<unknown> = Promise.resolve();
  function serialPatch(run: () => Promise<Response>): Promise<Response> {
    const next = patchQueue.then(run);
    patchQueue = next.catch(() => undefined);
    return next;
  }
  let projection: ThreadProjection | undefined;
  let lifecycle: LifecycleService | undefined;
  let completionWatch: { stop(): void } | undefined;
  let autoCompleteWatch: { stop(): void } | undefined;
  let briefWatch: { stop(): void } | undefined;
  let splitWatch: { stop(): void } | undefined;
  /** Set by `routes`; `split_threads` runs only after the Harness opened. */
  let openHarness: Harness | undefined;
  // Tools run only after the Harness opened, so `routes` has built the service by then.
  const writeSummaryTool = createWriteSummaryTool(() => {
    if (lifecycle === undefined) throw new Error("threads lifecycle is not built yet");
    return lifecycle.writeSummary;
  });
  let propose: ProposeThreads | undefined;
  let planStore: PlanStore | undefined;
  let branchService: BranchService | undefined;
  let proposePlan: ProposePlan | undefined;
  const proposeThreadsTool = createProposeThreadsTool(() => {
    if (proposePlan === undefined) throw new Error("threads propose_threads is not built yet");
    return proposePlan;
  });
  const splitThreadsTool = createSplitThreadsTool({
    propose: () => {
      if (propose === undefined) throw new Error("threads propose_threads is not built yet");
      return propose;
    },
    harness: () => {
      if (openHarness === undefined) throw new Error("threads split_threads is not built yet");
      return openHarness;
    },
    context,
  });
  const splitterExtension = createSplitterExtension(splitThreadsTool);
  const suggestTagsTool = createSuggestTagsTool({
    projection: () => {
      if (projection === undefined) throw new Error("threads projection is not built yet");
      return projection;
    },
    context,
  });

  return {
    name: "threads",
    projection() {
      if (projection === undefined) throw new Error("threads projection is not built yet");
      return projection;
    },
    settings(threadId) {
      if (projection === undefined) throw new Error("threads projection is not built yet");
      const thread = projection.thread(threadId);
      if (thread === undefined || thread.doc.deletedAt !== undefined) return undefined;
      return effectiveSettings(projection, thread, defaults);
    },
    settingsSettled,
    plans() {
      if (planStore === undefined) throw new Error("threads plan store is not built yet");
      return planStore;
    },
    branches() {
      if (branchService === undefined) throw new Error("threads branches are not built yet");
      return branchService;
    },
    harness() {
      return {
        extensions: [
          defineExtension({
            name: THREADS_EXTENSION,
            tools: [writeSummaryTool, proposeThreadsTool, suggestTagsTool],
          }),
        ],
        optionalExtensions: [splitterExtension],
      };
    },
    routes({ api, harness, models, modelConfig, log }) {
      const { defaultModel } = modelConfig;
      globalSettings = () => ({
        ...defaultRunSettingsView(),
        model:
          defaultModel === undefined
            ? null
            : { provider: defaultModel.provider, id: defaultModel.id },
        needsYouMode: needsYouMode(),
      });
      const built = createThreadProjection({ harness, log, context });
      projection = built;
      const roots = createRootService({ harness, projection: built, context });
      const branches = createBranchService({ harness, projection: built, context });
      const lifecycleService = createLifecycleService({
        harness,
        projection: built,
        context,
        writeSummaryTool,
      });
      lifecycle = lifecycleService;
      const pullService = createPullService({ harness, projection: built, context });
      openHarness = harness;
      const splitService = createSplitService({ harness, projection: built, context });
      splitWatch = watchSplits({
        harness,
        projection: built,
        extension: splitterExtension,
        tool: splitThreadsTool,
        splitterModel: modelConfig.splitterModel,
        log,
        context,
      });
      briefWatch = watchSideQuestBriefs({ harness, projection: built, log, context });
      completionWatch = watchCompletions({
        harness,
        lifecycle: lifecycleService,
        ready: () => built.ready(),
        log,
        context,
      });
      autoCompleteWatch = watchAutoComplete({
        harness,
        projection: built,
        lifecycle: lifecycleService,
        enabled: (threadId) => {
          const thread = built.thread(threadId);
          if (thread === undefined || thread.doc.deletedAt !== undefined) return false;
          return effectiveSettings(built, thread, defaults).autoComplete;
        },
        log,
      });
      propose = createProposeThreads({ harness, projection: built, branches, context });
      branchService = branches;
      planStore = createPlanStore({ harness, context });
      proposePlan = createProposePlan({
        projection: built,
        plans: planStore,
        ...(options.proposeCheck === undefined ? {} : { check: options.proposeCheck }),
      });
      // §8: registered before the runs feature serves sends, so a missing folder refuses them.
      refuseSendsWhilePathMissing({ api, projection: built, projects: () => options.projects?.() });

      api.get(
        apiRoutes.listRoots.path,
        zValidator("query", apiRoutes.listRoots.query, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          await built.ready();
          return c.json({
            roots: listRoots(built, c.req.valid("query")),
          } satisfies ListRootsResponse);
        },
      );

      api.post(
        apiRoutes.createRoot.path,
        zValidator("json", apiRoutes.createRoot.body, (result) =>
          result.success ? undefined : createRootInvalid(result.error),
        ),
        async (c) => {
          await built.ready();
          const input = await withRootProject(options.projects?.(), c.req.valid("json"));
          if (input instanceof Response) return input;
          const result = await roots.createRoot(input);
          if (result.kind === "repo_invalid") {
            return apiErrorResponse({ status: 400, code: "repo_invalid", message: result.message });
          }
          const root = rootSummary(built, result.rootId);
          if (root === undefined) throw new Error(`root ${result.rootId} is not in the projection`);
          return c.json(
            { root } satisfies CreateRootResponse,
            result.kind === "created" ? 201 : 200,
          );
        },
      );

      api.get(
        apiRoutes.listThreads.path,
        zValidator("query", apiRoutes.listThreads.query, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          await built.ready();
          await settingsSettled();
          const query = c.req.valid("query");
          return c.json({
            threads: listThreads(built, query, defaults),
          } satisfies ListThreadsResponse);
        },
      );

      api.get(
        apiRoutes.tracker.path,
        zValidator("query", apiRoutes.tracker.query, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          await built.ready();
          return c.json({
            rows: listTracker(built, c.req.valid("query")),
          } satisfies TrackerResponse);
        },
      );

      api.post(
        apiRoutes.fork.path,
        zValidator("param", apiRoutes.fork.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("json", apiRoutes.fork.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const { id } = c.req.valid("param");
          const body = c.req.valid("json");
          return branchResponse(
            await branches.fork({
              parentId: id,
              requestId: body.requestId,
              title: body.title,
              ...(body.anchorEntryId === undefined ? {} : { anchorEntryId: body.anchorEntryId }),
              ...(body.execution === undefined ? {} : { execution: body.execution }),
              ...(body.mode === undefined ? {} : { mode: body.mode }),
            }),
          );
        },
      );

      api.post(
        apiRoutes.sideQuest.path,
        zValidator("param", apiRoutes.sideQuest.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("json", apiRoutes.sideQuest.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const { id } = c.req.valid("param");
          const body = c.req.valid("json");
          return branchResponse(
            await branches.sideQuest({
              parentId: id,
              requestId: body.requestId,
              title: body.title,
              ...(body.instruction === undefined ? {} : { instruction: body.instruction }),
              ...(body.mode === undefined ? {} : { mode: body.mode }),
            }),
          );
        },
      );

      api.post(
        apiRoutes.addBranch.path,
        zValidator("param", apiRoutes.addBranch.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("json", apiRoutes.addBranch.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const { id } = c.req.valid("param");
          const body = c.req.valid("json");
          return branchResponse(
            await branches.addBranch({
              parentId: id,
              requestId: body.requestId,
              title: body.title,
              brief: body.brief,
              mode: body.mode,
              ...(body.dependsOn === undefined ? {} : { dependsOn: body.dependsOn }),
              ...(body.execution === undefined ? {} : { execution: body.execution }),
            }),
          );
        },
      );

      api.post(
        apiRoutes.complete.path,
        zValidator("param", apiRoutes.complete.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("json", apiRoutes.complete.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          await built.ready();
          const { id } = c.req.valid("param");
          const body = c.req.valid("json");
          return lifecycleResponse(
            await lifecycleService.complete({
              threadId: id,
              requestId: body.requestId,
              summary: body.summary,
            }),
          );
        },
      );

      api.post(
        apiRoutes.drop.path,
        zValidator("param", apiRoutes.drop.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("json", apiRoutes.drop.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          await built.ready();
          const { id } = c.req.valid("param");
          const body = c.req.valid("json");
          return lifecycleResponse(
            await lifecycleService.drop({ threadId: id, reason: body.reason ?? null }),
          );
        },
      );

      api.post(
        apiRoutes.cancelFork.path,
        zValidator("param", apiRoutes.cancelFork.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("json", apiRoutes.cancelFork.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          await built.ready();
          const { groupId } = c.req.valid("param");
          return lifecycleResponse(await lifecycleService.cancelFork({ groupId }));
        },
      );

      api.post(
        apiRoutes.pull.path,
        zValidator("param", apiRoutes.pull.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("json", apiRoutes.pull.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          await built.ready();
          const { id } = c.req.valid("param");
          const { fromThreadId } = c.req.valid("json");
          return lifecycleResponse(await pullService.pull({ threadId: id, fromThreadId }));
        },
      );

      api.post(
        apiRoutes.reopen.path,
        zValidator("param", apiRoutes.reopen.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("json", apiRoutes.reopen.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          await built.ready();
          const { id } = c.req.valid("param");
          const { requestId } = c.req.valid("json");
          return lifecycleResponse(await lifecycleService.reopen({ threadId: id, requestId }));
        },
      );

      api.post(
        apiRoutes.pullForkGroup.path,
        zValidator("param", apiRoutes.pullForkGroup.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("json", apiRoutes.pullForkGroup.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          await built.ready();
          const { groupId } = c.req.valid("param");
          return lifecycleResponse(await pullService.pullGroup({ groupId }));
        },
      );

      api.post(
        apiRoutes.split.path,
        zValidator("param", apiRoutes.split.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("json", apiRoutes.split.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          await built.ready();
          const { id } = c.req.valid("param");
          const result = await splitService.split({ threadId: id, ...c.req.valid("json") });
          switch (result.kind) {
            case "accepted":
            case "replayed":
              return c.json({ ok: true } satisfies AckResponse);
            case "not_found":
              return apiErrorResponse({ status: 404, code: "not_found", message: result.message });
            case "bad_request":
              return apiErrorResponse({
                status: 400,
                code: "bad_request",
                message: result.message,
              });
            case "conflict":
              return apiErrorResponse({ status: 409, code: "conflict", message: result.message });
            default: {
              const exhaustive: never = result;
              return exhaustive;
            }
          }
        },
      );

      registerTagRoutes({
        api,
        harness,
        projection: built,
        context,
        row: (thread) => chatListItem(built, thread, defaults),
        invalid: badRequest,
        serial: serialPatch,
      });

      api.patch(
        apiRoutes.patchThread.path,
        zValidator("param", apiRoutes.patchThread.params, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        zValidator("json", apiRoutes.patchThread.body, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        (c) =>
          // One PATCH at a time: two dependency links checked before either commits could close
          // a cycle between them (FR-11). The commit updates the projection before it resolves.
          serialPatch(async () => {
            await built.ready();
            const { id } = c.req.valid("param");
            const body = c.req.valid("json");
            const thread = built.thread(id);
            if (thread === undefined || thread.doc.deletedAt !== undefined) {
              return apiErrorResponse({
                status: 404,
                code: "not_found",
                message: "No such thread",
              });
            }
            const { dependsOn, settings } = body;
            const model = settings?.model;
            if (model != null && models.getModel(model.provider, model.id) === undefined) {
              return apiErrorResponse({
                status: 400,
                code: "bad_request",
                message: `settings.model: no model ${model.provider}/${model.id}`,
              });
            }
            if (dependsOn !== undefined) {
              const check = checkDependsOn({
                projection: built,
                thread: { id, rootId: thread.doc.rootId },
                dependsOn,
              });
              if (!check.ok) {
                const rejected = dependsOnRejection(check.error);
                return apiErrorResponse({
                  status: 400,
                  code: rejected.kind,
                  message: rejected.message,
                });
              }
            }
            const modeChange: ModeChangeEntryData | undefined =
              body.mode === undefined || body.mode === thread.doc.mode
                ? undefined
                : { from: thread.doc.mode, to: body.mode };
            const conversation =
              modeChange === undefined
                ? undefined
                : await harness.conversation(thread.conversationId, context);
            await harness.commit(async (tx) => {
              // The row exists, so the seed is never used to create one.
              const row = await tx.doc(ThreadDocs, id, thread.doc);
              if (modeChange !== undefined) {
                row.mode = modeChange.to;
                // The Phase line in the transcript (FR-4); the model does not see it.
                await conversation?.submit(tx, {
                  type: "write",
                  entry: { kind: MODE_CHANGE_ENTRY_KIND, data: modeChange },
                });
              }
              if (body.title !== undefined) row.title = body.title;
              if (body.archived !== undefined) row.archived = body.archived;
              // FR-12a: archiving clears auto-start.
              if (body.archived === true) delete row.autoStart;
              if (dependsOn !== undefined) row.dependsOn = [...dependsOn];
              if (body.tags !== undefined) Object.assign(row, editTags(row, body.tags));
              if (settings !== undefined) {
                row.settings = applyRunSettingsPatch(row.settings, settings);
              }
            }, context);
            // The commit resolves after publication, and the row observer runs at publication.
            const updated = built.thread(id);
            if (updated === undefined) throw new Error(`thread ${id} left the projection`);
            await settingsSettled();
            return Response.json({
              thread: chatListItem(built, updated, defaults),
            } satisfies PatchThreadResponse);
          }),
      );
    },
    close() {
      completionWatch?.stop();
      autoCompleteWatch?.stop();
      briefWatch?.stop();
      splitWatch?.stop();
      projection?.stop();
    },
  };
}
