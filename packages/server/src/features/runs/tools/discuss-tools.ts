/**
 * Discuss-mode tools (spec §12.2, FR-17): git-backed `read`, `ls`, `grep` at the thread's fixed
 * commit, and the argv `run` tool in a per-thread scratch worktree.
 *
 * Tools in a pi-durable registry are shared by every conversation of the harness
 * (harness/types.d.ts:355, `agent.tools` at :551-556), so the factory takes a resolver that maps
 * the calling conversation (`ToolExecutionApi.conversationId`, :233) to its discuss target.
 */
import type { CheckQueue } from "@/features/checks/check-queue";
import type { ApprovalGrants } from "../approvals/approval-grants";
import type { Context } from "@earendil-works/chord/context";
import type {
  ConversationId,
  HookRegistration,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import type { RunAllowlist } from "./argv-policy";
import type { CommitSha } from "./git-tree";
import {
  createReadTools,
  DEFAULT_READ_LIMITS,
  type ReadLimits,
  type ResolveOutsideAccess,
} from "./read-tools";
import {
  createRunApprovalHook,
  createRunTool,
  DEFAULT_RUN_LIMITS,
  type ResolveRunTarget,
  type RunLimits,
} from "./run-tool";
import type { ScratchWorktrees } from "./scratch";

export type DiscussTarget = {
  /** The root repo's checkout. Read tools read its object database; `run` never runs here. */
  readonly repoPath: string;
  /** The fixed commit the read tools see and the scratch worktree is created at. */
  readonly commit: CommitSha;
  readonly rootId: string;
  readonly threadId: string;
  readonly allowlist: RunAllowlist;
  /** Tree-roles FR-DE3: the node's edit worktree; `run` runs there instead of a scratch one. */
  readonly worktree?: string;
};

export type ResolveDiscussTarget = (input: {
  readonly conversationId: ConversationId;
  readonly context: Context;
}) => Promise<DiscussTarget | undefined>;

/** The `run` tool's view of a discuss target. */
function runTarget(resolveTarget: ResolveDiscussTarget): ResolveRunTarget {
  return async (request) => {
    const target = await resolveTarget(request);
    if (target === undefined) return undefined;
    return {
      scratch: {
        repoPath: target.repoPath,
        rootId: target.rootId,
        threadId: target.threadId,
        commit: target.commit,
      },
      allowlist: target.allowlist,
      ...(target.worktree === undefined ? {} : { worktree: target.worktree }),
    };
  };
}

/** The hooks the discuss tools need: `run` off the allowlist waits for the user's approval. */
export function createDiscussHooks(
  resolveTarget: ResolveDiscussTarget,
  grants?: Pick<ApprovalGrants, "covers">,
): HookRegistration[] {
  return [createRunApprovalHook(runTarget(resolveTarget), grants)];
}

export function createDiscussTools(input: {
  readonly resolveTarget: ResolveDiscussTarget;
  /** Home, protected paths and grants of the calling thread. Absent: outside paths are refused. */
  readonly resolveOutside?: ResolveOutsideAccess;
  readonly worktrees: ScratchWorktrees;
  readonly readLimits?: ReadLimits;
  readonly runLimits?: RunLimits;
  /** Heavy test commands from `run` wait their turn here (tree-roles FR-S3). */
  readonly checks?: CheckQueue;
  /** Approvals the user granted for the whole tree; pass the hooks' too. */
  readonly grants?: Pick<ApprovalGrants, "covers">;
  /** Tags `run`'s processes as the thread's (`processes/node-processes`). */
  readonly processEnv?: (threadId: string) => Readonly<Record<string, string>>;
}): ToolRegistration[] {
  const readTools = createReadTools({
    resolveTree: async (request) => {
      const target = await input.resolveTarget(request);
      return target === undefined
        ? undefined
        : { repoPath: target.repoPath, commit: target.commit };
    },
    ...(input.resolveOutside === undefined ? {} : { resolveOutside: input.resolveOutside }),
    limits: input.readLimits ?? DEFAULT_READ_LIMITS,
  });
  const run = createRunTool({
    resolveTarget: runTarget(input.resolveTarget),
    ...(input.resolveOutside === undefined ? {} : { resolveOutside: input.resolveOutside }),
    worktrees: input.worktrees,
    limits: input.runLimits ?? DEFAULT_RUN_LIMITS,
    ...(input.checks === undefined ? {} : { checks: input.checks }),
    ...(input.grants === undefined ? {} : { grants: input.grants }),
    ...(input.processEnv === undefined ? {} : { processEnv: input.processEnv }),
  });
  return [...readTools, run];
}
