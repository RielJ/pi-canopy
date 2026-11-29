/**
 * "Let agent resolve" (loop factory FR-M2): an agent resolves a node's integration conflict.
 *
 * - `POST /threads/:id/agent-resolve-integration` starts a run on the node's own conversation (its
 *   agent knows its side of the merge). One commit records the request, writes the
 *   `canopy.agentResolves` marker, selects the build extension with `cwd` at the feature's
 *   integration worktree, and submits a prompt that names the conflicting files and both branches.
 * - While the marker is open, the build guard (`buildGuardTarget`) allows writes inside the
 *   integration worktree instead of the node's own worktree.
 * - When the run ends (failed and aborted runs included), {@link AgentResolve.runEnded} runs the
 *   "I resolved it" check (`FeatureMerge.resolveIntegration`): the node goes Done, or stays Needs
 *   you while files are unmerged. Then the marker is retired and the agent settings go back to what
 *   they were before the run.
 * - Idempotent by request id (`canopy.agentResolveRequests`): a retried request starts nothing.
 */
import { applyAgentFor } from "./agent-for";
import { threadRole } from "@pi-canopy/shared/threads/thread-role";
import type { Context } from "@earendil-works/chord/context";
import {
  type AgentChange,
  configure,
  defineDocFamily,
  type Extension,
  type Harness,
} from "@earendil-works/pi-durable";
import { zValidator } from "@hono/zod-validator";
import { apiRoutes, type AgentResolveIntegrationResponse } from "@pi-canopy/shared/api/endpoints";
import type { Hono } from "hono";
import type { Logger } from "pino";
import type { z } from "zod";
import { apiErrorResponse } from "@/app/errors";
import type { ApiEnv } from "@/app/feature";
import type { FeatureMerge } from "@/features/feature-roots/merge/feature-merge";
import type { ThreadProjection } from "@/features/threads/views/projection";

/** An open agent resolve, keyed by node id. Written in the submitting commit. */
export type AgentResolveDoc = {
  requestId: string;
  /** The integration worktree the run works in. */
  path: string;
  /** The agent settings to go back to once the run ends. */
  restore: { cwd: string | null; build: boolean };
};

export const AgentResolves = defineDocFamily<AgentResolveDoc, AgentResolveDoc>({
  kind: "canopy.agentResolves",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => seed,
  checkpointWhen: () => true,
});

/** Request idempotency, keyed by request id. */
export type AgentResolveRequestDoc = { threadId: string };

export const AgentResolveRequests = defineDocFamily<AgentResolveRequestDoc, AgentResolveRequestDoc>(
  {
    kind: "canopy.agentResolveRequests",
    version: 1,
    scope: "session",
    family: true,
    initial: (seed) => seed,
    checkpointWhen: () => true,
  },
);

/** Spend cap for a resolve run: a few files, not a build. */
export const AGENT_RESOLVE_MAX_TURNS = 40;

export type AgentResolveIntegration = Pick<
  FeatureMerge,
  "integrationConflict" | "resolveIntegration"
>;

const NO_INTEGRATION: AgentResolveIntegration = {
  integrationConflict: () => undefined,
  resolveIntegration: async () => ({ kind: "not_found", message: "No feature merge" }),
};

export type AgentResolveResult =
  | { readonly kind: "accepted"; readonly threadId: string }
  | { readonly kind: "not_found"; readonly message: string }
  | { readonly kind: "conflict"; readonly message: string };

export type AgentResolve = {
  start(nodeId: string, requestId: string): Promise<AgentResolveResult>;
  /** Call after every run end; does nothing for a thread without an open resolve. */
  runEnded(threadId: string): void;
};

export function agentResolvePrompt(input: {
  readonly path: string;
  readonly files: readonly string[];
  readonly nodeBranch: string;
  readonly featureBranch: string;
}): string {
  const files = input.files.map((file) => `- ${file}`).join("\n");
  return [
    `Merging your branch ${input.nodeBranch} into the feature branch ${input.featureBranch} conflicts.`,
    `The merge is open in the integration worktree ${input.path}; your tools work there now.`,
    `"Ours" is ${input.featureBranch} (the other nodes' work), "theirs" is ${input.nodeBranch} (yours).`,
    `Conflicting files:\n${files}`,
    "Edit each file so it keeps the intent of both sides and has no conflict markers, then `git add` it.",
    "Do not commit, abort the merge, or switch branches: when you finish, the server commits the merge.",
  ].join("\n\n");
}

export function createAgentResolve(options: {
  readonly harness: Harness;
  readonly projection: Pick<ThreadProjection, "ready" | "thread">;
  /** Absent (no feature merge wired): no node has an integration conflict. */
  readonly integration?: () => AgentResolveIntegration;
  readonly buildExtension: Extension;
  readonly isRunActive: (threadId: string) => boolean;
  readonly log: Pick<Logger, "info" | "warn" | "error">;
  readonly context: Context;
}): AgentResolve {
  const { harness, projection, context, log } = options;
  const integration = options.integration ?? (() => NO_INTEGRATION);

  async function finish(threadId: string): Promise<void> {
    const marker = await harness.snapshot(AgentResolves, threadId, context);
    if (marker === undefined) return;
    const result = await integration().resolveIntegration(threadId);
    if ("kind" in result)
      log.warn({ threadId, message: result.message }, "agent resolve left the conflict open");
    else log.info({ threadId, sha: result.sha }, "agent resolved an integration conflict");
    const conversationId = projection.thread(threadId)?.conversationId;
    await harness.commit(async (tx) => {
      await tx.retireDoc(AgentResolves, threadId);
      if (conversationId === undefined) return;
      await configure(tx, conversationId, { cwd: marker.restore.cwd });
      const row = projection.thread(threadId)?.doc;
      if (row !== undefined) {
        await applyAgentFor(tx, conversationId, {
          role: threadRole(row, (id) => projection.thread(id)?.doc),
          run: marker.restore.build ? "build" : "discuss",
        });
      }
    }, context);
  }

  return {
    async start(nodeId, requestId) {
      await projection.ready();
      const thread = projection.thread(nodeId);
      if (thread === undefined || thread.doc.deletedAt !== undefined)
        return { kind: "not_found", message: "No such thread" };
      const seen = await harness.snapshot(AgentResolveRequests, requestId, context);
      if (seen !== undefined) {
        return seen.threadId === nodeId
          ? { kind: "accepted", threadId: nodeId }
          : { kind: "conflict", message: "The request id was used for another thread" };
      }
      const conflict = integration().integrationConflict(nodeId);
      if (conflict === undefined)
        return { kind: "not_found", message: "This node has no open integration conflict." };
      if ((await harness.snapshot(AgentResolves, nodeId, context)) !== undefined)
        return { kind: "conflict", message: "An agent is already resolving this conflict" };
      if (options.isRunActive(nodeId))
        return { kind: "conflict", message: "A run is active in this thread" };
      const featureBranch = projection.thread(thread.doc.rootId)?.doc.featureBranch;
      const nodeBranch = thread.doc.build?.branch;
      if (featureBranch === undefined || nodeBranch === undefined)
        return { kind: "not_found", message: "This node has no open integration conflict." };
      const conversation = await harness.conversation(thread.conversationId, context);
      if (conversation === undefined) return { kind: "not_found", message: "No such thread" };
      const agent = await conversation.agent(context);
      const marker: AgentResolveDoc = {
        requestId,
        path: conflict.path,
        restore: {
          cwd: agent.cwd ?? null,
          build: agent.extensions.some((e) => e.name === options.buildExtension.name),
        },
      };
      const settings: AgentChange = {
        cwd: conflict.path,
        maxTurns: AGENT_RESOLVE_MAX_TURNS,
      };
      const content = agentResolvePrompt({
        path: conflict.path,
        files: conflict.files,
        nodeBranch,
        featureBranch,
      });
      await harness.commit(async (tx) => {
        await tx.doc(AgentResolveRequests, requestId, { threadId: nodeId });
        await tx.doc(AgentResolves, nodeId, marker);
        await configure(tx, conversation.id, settings);
        const row = projection.thread(nodeId)?.doc;
        if (row !== undefined) {
          await applyAgentFor(tx, conversation.id, {
            role: threadRole(row, (id) => projection.thread(id)?.doc),
            run: "build",
          });
        }
        await conversation.submit(tx, { type: "input", content, requestId });
      }, context);
      log.info({ threadId: nodeId, path: conflict.path }, "agent resolve started");
      return { kind: "accepted", threadId: nodeId };
    },
    runEnded(threadId) {
      finish(threadId).catch((err: unknown) =>
        log.error({ err, threadId }, "could not finish an agent resolve"),
      );
    },
  };
}

/** `POST /threads/:id/agent-resolve-integration`. */
export function registerAgentResolveRoute(
  api: Hono<ApiEnv>,
  service: AgentResolve,
  badRequest: (error: z.core.$ZodError) => Response,
): void {
  const route = apiRoutes.agentResolveIntegration;
  api.post(
    route.path,
    zValidator("param", route.params, (r) => (r.success ? undefined : badRequest(r.error))),
    zValidator("json", route.body, (r) => (r.success ? undefined : badRequest(r.error))),
    async (c) => {
      const result = await service.start(c.req.valid("param").id, c.req.valid("json").requestId);
      switch (result.kind) {
        case "accepted":
          return c.json({ threadId: result.threadId } satisfies AgentResolveIntegrationResponse);
        case "not_found":
          return apiErrorResponse({ status: 404, code: "not_found", message: result.message });
        case "conflict":
          return apiErrorResponse({ status: 409, code: "conflict", message: result.message });
        default: {
          const exhaustive: never = result;
          return exhaustive;
        }
      }
    },
  );
}
