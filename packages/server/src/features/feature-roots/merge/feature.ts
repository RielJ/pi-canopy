/**
 * The feature-merge server feature (loop factory FR-M2 to FR-M5): `POST /roots/:id/merge-feature`,
 * `POST /roots/:id/cleanup`, `POST /threads/:id/resolve-integration`, and the `canopy-feature-merge` extension with `merge_feature` and
 * `cleanup_feature`. The service is in `feature-merge.ts`, the git steps in `feature-git.ts`.
 *
 * The feature builds its service in its own `routes` hook (it needs the Harness, the projection and
 * the data dir), starts it there, and stops it on close. List it before `runs`, whose `routes`
 * wraps the runtime with `service().wrapRuntime(...)`, so an integration conflict shows Needs you
 * (`merge_conflict`).
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  defineExtension,
  defineTool,
  type Extension,
  hook,
  ToolTask,
} from "@earendil-works/pi-durable";
import { zValidator } from "@hono/zod-validator";
import { apiRoutes } from "@pi-canopy/shared/api/endpoints";
import type {
  CleanupFeatureResult,
  MergeFeatureResult,
} from "@pi-canopy/shared/feature-roots/feature-root";
import {
  CLEANUP_FEATURE_TOOL_NAME,
  CleanupFeatureArgsSchema,
  MARK_FEATURE_DONE_TOOL_NAME,
  MarkFeatureDoneArgsSchema,
  MERGE_FEATURE_TOOL_NAME,
  MergeFeatureArgsSchema,
} from "@pi-canopy/shared/threads/agent-tools";
import { z } from "zod";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import { approvalGate } from "@/features/runs/approvals/approval-gate";
import { ownsViewOf, treeOwners } from "@/features/runs/owns-guard";
import { toolParameters } from "@/features/runs/tools/schema";
import type { PlanStore } from "@/features/plans/plan-store";
import type { PiGraft } from "@/features/pi-trees/graft/pi-graft";
import { taskFollowsThreadInTx } from "@/features/tasks/task-lifecycle";
import { createWakeWithMessage } from "@/features/threads/lifecycle/wake-with-message";
import { releaseCommit, watchTreeReleases } from "@/features/feature-roots/release/tree-release";
import { milestoneWriter, watchMilestones } from "@/features/improve/driver/milestones";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { appendNotice, harnessThreadWriter } from "@/features/threads/thread-writes";
import { late } from "@/lib/late";
import {
  createFeatureMerge,
  type FeatureMergeProjection,
  type FeatureMerge,
  type FeatureMergeFailure,
} from "./feature-merge";
import { FEATURE_HEAD_EXTENSION } from "@/features/runs/agent-for";

function failureResponse(failure: FeatureMergeFailure): Response {
  if (failure.kind === "not_found")
    return apiErrorResponse({ status: 404, code: "not_found", message: failure.message });
  if (failure.kind === "refused")
    return apiErrorResponse({
      status: 409,
      code: "conflict",
      message: failure.message,
      ...(failure.files === undefined ? {} : { details: { files: [...failure.files] } }),
    });
  return apiErrorResponse({ status: 500, code: "internal", message: failure.message });
}

function isFailure<T extends MergeFeatureResult | CleanupFeatureResult>(
  value: T | FeatureMergeFailure,
): value is FeatureMergeFailure {
  return "kind" in value;
}

function mergeSummary(result: MergeFeatureResult): string {
  switch (result.result) {
    case "merged":
      return `Merged into base at ${result.sha}.`;
    case "already_merged":
      return "Already merged; nothing changed.";
    case "conflict":
      return `Conflict in ${result.files.join(", ")}; the merge was aborted.`;
  }
}

/** F55: a refusal's files are data for the web app; the model gets them in its tool output. */
function failureText(failure: FeatureMergeFailure): string {
  return failure.kind === "refused" && failure.files !== undefined && failure.files.length > 0
    ? `${failure.message} Files: ${failure.files.join(", ")}`
    : failure.message;
}

const MERGE_REASON = "merge this feature into the base branch";
const CLEANUP_REASON = "remove this feature's worktrees and merged branches";

/** The merge tool a call needs approval for; `cleanup_feature` with `keep: true` only hides. */
function gatedTool(name: string, args: unknown): "merge" | "cleanup" | undefined {
  if (name === MERGE_FEATURE_TOOL_NAME) return "merge";
  if (name !== CLEANUP_FEATURE_TOOL_NAME) return undefined;
  const parsed = CleanupFeatureArgsSchema.safeParse(args);
  return parsed.success && parsed.data.keep === true ? undefined : "cleanup";
}

/**
 * `merge_feature` and `cleanup_feature`; they act on the calling conversation's feature root.
 * `service` is read per call: tools run after `routes` built it.
 */
export function createFeatureMergeExtension(service: () => FeatureMerge): Extension {
  const text = (value: string) => [{ type: "text" as const, text: value }];
  return defineExtension({
    name: FEATURE_HEAD_EXTENSION,
    hooks: [
      // Tree-roles FR-T8: a merge or a cleanup that would run parks an approval card at the end
      // of the output; one the tree's state refuses gets no card.
      hook(ToolTask, {
        beforeTool: async (call, api, context) => {
          const tool = gatedTool(call.name, call.arguments);
          if (tool === undefined) return undefined;
          // A refused call runs: the tool returns the refusal as its own error, with no card.
          const refusal = await service().refusal(String(api.conversationId), tool);
          if (refusal !== undefined) return undefined;
          return approvalGate(
            api,
            {
              callId: call.id,
              tool: call.name,
              reason: tool === "merge" ? MERGE_REASON : CLEANUP_REASON,
              detail: "",
            },
            context,
          );
        },
      }),
    ],
    tools: [
      defineTool({
        name: MERGE_FEATURE_TOOL_NAME,
        description:
          "HEADs only: merge this feature's branch into the project's base branch. Never pushes. Refuses, " +
          "naming the unfinished nodes, until every node of the feature is Done; then it asks " +
          "the user with an approval card and merges on Approve. Also refuses a dirty main " +
          "checkout or a base checked out in another worktree.",
        parameters: toolParameters(MergeFeatureArgsSchema),
        replay: "safe",
        execute: async (rawArgs, api) => {
          const args = MergeFeatureArgsSchema.safeParse(rawArgs);
          if (!args.success) return { output: text(z.prettifyError(args.error)), isError: true };
          const result = await service().mergeFeature(String(api.conversationId));
          if (isFailure(result)) return { output: text(failureText(result)), isError: true };
          return { output: text(mergeSummary(result)), details: result };
        },
      }),
      defineTool({
        name: MARK_FEATURE_DONE_TOOL_NAME,
        description:
          "HEADs only: mark a HEAD-led feature done once it meets its acceptance bar (its brief " +
          "when it has none), with the feature summary. Nothing merges: the user clicks Graft into <base> or asks you to call " +
          "merge_feature, and their feedback starts another round.",
        parameters: toolParameters(MarkFeatureDoneArgsSchema),
        replay: "safe",
        execute: async (rawArgs, api) => {
          const args = MarkFeatureDoneArgsSchema.safeParse(rawArgs);
          if (!args.success) return { output: text(z.prettifyError(args.error)), isError: true };
          const result = await service().markDone(String(api.conversationId), args.data.summary);
          if ("kind" in result) return { output: text(result.message), isError: true };
          return {
            output: text(
              "The feature is marked done. The user confirms the merge or sends feedback.",
            ),
            details: { summary: args.data.summary },
          };
        },
      }),
      defineTool({
        name: CLEANUP_FEATURE_TOOL_NAME,
        description:
          "HEADs only: once the feature is merged, remove its worktrees and delete its merged branches " +
          "(never unmerged ones), after the user approves. keep: true only hides the offer.",
        parameters: toolParameters(CleanupFeatureArgsSchema),
        replay: "safe",
        execute: async (rawArgs, api) => {
          const args = CleanupFeatureArgsSchema.safeParse(rawArgs);
          if (!args.success) return { output: text(z.prettifyError(args.error)), isError: true };
          const result = await service().cleanupFeature(String(api.conversationId), {
            keep: args.data.keep ?? false,
          });
          if (isFailure(result)) return { output: text(result.message), isError: true };
          const kept =
            result.unmergedBranches.length === 0
              ? ""
              : ` Kept unmerged: ${result.unmergedBranches.join(", ")}.`;
          const summary =
            result.cleanup === "kept"
              ? "Kept everything; the offer is hidden."
              : `Removed ${result.removedWorktrees.length} worktrees, deleted ` +
                `${result.deletedBranches.length} branches.${kept}`;
          return { output: text(summary), details: result };
        },
      }),
    ],
  });
}

export type FeatureMergeFeature = ServerFeature & {
  readonly extension: Extension;
  /**
   * The service. Available from this feature's `routes` hook on, so a feature listed after it (runs)
   * may call it in its own `routes`; throws before that.
   */
  service(): FeatureMerge;
};

export function createFeatureMergeFeature({
  projection,
  plans,
  pi = () => undefined,
}: {
  /** Read in `routes`. */
  projection: () => FeatureMergeProjection & Pick<ThreadProjection, "forkGroup">;
  /** U8: the launched plans, for which node owns a file that conflicts with base. */
  plans?: () => Pick<PlanStore, "get">;
  /** Read per request: Merge and Clean up of pi trees. The pi trees feature builds it later. */
  pi?: () => PiGraft | undefined;
}): FeatureMergeFeature {
  const built = late<FeatureMerge>("feature merge");
  const service = built.get;
  const extension = createFeatureMergeExtension(service);
  let releases: { stop(): void } | undefined;
  let milestones: { stop(): void } | undefined;
  return {
    name: "feature-merge",
    extension,
    service,
    harness: () => ({ extensions: [extension] }),
    close() {
      releases?.stop();
      milestones?.stop();
      built.peek()?.stop();
    },
    routes({ api, harness, paths, log }) {
      const live = projection();
      const merger = createFeatureMerge({
        projection: live,
        dataDir: paths.dataDir,
        updateThread: harnessThreadWriter(harness, live),
        closeTasks: async (rootId) => {
          const root = live.thread(rootId)?.doc;
          if (root === undefined) return;
          const owners = [rootId, ...(root.featureOf === undefined ? [] : [root.featureOf])];
          await harness.commit(async (tx) => {
            for (const threadId of owners) {
              await taskFollowsThreadInTx(tx, {
                threadId,
                taskId: live.thread(threadId)?.doc.taskId,
                event: "completed",
                now: Date.now(),
              });
            }
          }, BACKGROUND_CONTEXT);
        },
        notice: (threadId, data) => appendNotice({ harness, projection: live, threadId, data }),
        log,
        owners: (rootId) => treeOwners(ownsViewOf(live, plans?.()), rootId),
        wake: createWakeWithMessage({
          harness,
          projection: live,
          log,
          context: BACKGROUND_CONTEXT,
        }),
      });
      built.set(merger);
      merger.start().catch((err: unknown) => log.error({ err }, "feature merge did not start"));
      // Multi-tree Grow FR-W5: a tree that waits for others starts once they all merged.
      // FR-M1: the driver chat gets a row when one of its trees launches, starts, ends or stalls.
      const milestone = milestoneWriter({ harness, projection: live, context: BACKGROUND_CONTEXT });
      milestones = watchMilestones({ projection: live, append: milestone, log });
      releases = watchTreeReleases({
        projection: live,
        commit: releaseCommit({ harness, projection: live, context: BACKGROUND_CONTEXT }),
        milestone,
        log,
      });
      const merge = apiRoutes.mergeFeature;
      api.post(
        merge.path,
        zValidator("param", merge.params, (r) => (r.success ? undefined : badRequest(r.error))),
        zValidator("json", merge.body, (r) => (r.success ? undefined : badRequest(r.error))),
        async (c) => {
          const rootId = c.req.valid("param").id;
          const graft = pi();
          const result =
            graft?.owns(rootId) === true
              ? await graft.mergeFeature(rootId)
              : await merger.mergeFeature(rootId);
          return isFailure(result) ? failureResponse(result) : c.json(result);
        },
      );
      // FR-L4 send back: an accepted user message to a HEAD that marked its feature done clears
      // the mark. Wraps the runs feature's send route, listed after this feature.
      api.on("POST", apiRoutes.sendMessage.path, async (c, next) => {
        const arrived = Date.now();
        await next();
        const threadId = c.req.param("id");
        if (threadId !== undefined && c.res.ok) await merger.clearDone(threadId, arrived);
        return undefined;
      });
      const cleanup = apiRoutes.cleanupFeature;
      api.post(
        cleanup.path,
        zValidator("param", cleanup.params, (r) => (r.success ? undefined : badRequest(r.error))),
        zValidator("json", cleanup.body, (r) => (r.success ? undefined : badRequest(r.error))),
        async (c) => {
          const body = c.req.valid("json");
          const rootId = c.req.valid("param").id;
          const keep = { keep: body.keep ?? false };
          const graft = pi();
          const result =
            graft?.owns(rootId) === true
              ? await graft.cleanupFeature(rootId, keep)
              : await merger.cleanupFeature(rootId, keep);
          return isFailure(result) ? failureResponse(result) : c.json(result);
        },
      );
      // FR-M2 "I resolved it": 404 with no open conflict, 409 naming the files still unmerged.
      const resolve = apiRoutes.resolveIntegration;
      api.post(
        resolve.path,
        zValidator("param", resolve.params, (r) => (r.success ? undefined : badRequest(r.error))),
        zValidator("json", resolve.body, (r) => (r.success ? undefined : badRequest(r.error))),
        async (c) => {
          const result = await merger.resolveIntegration(c.req.valid("param").id);
          return "kind" in result ? failureResponse(result) : c.json({ sha: result.sha });
        },
      );
    },
  };
}
