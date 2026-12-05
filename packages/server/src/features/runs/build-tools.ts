/**
 * The build extension (FR-18, FR-19, §11.2): what a build run can use.
 *
 * - Tools: pi-durable's coding tools (`read`, `write`, `edit`, `bash`; the `CodingTools` set, built
 *   here from its parts so `bash` gets a `prepare`), plus `ask_user` and `finish` (the node's
 *   structured note, tree workflow K1a), `run_check` (the check queue, U3) and `todo_write` (the
 *   checklist the side panel shows, SP-22). They act in the conversation's
 *   environment, which `HarnessOptions.env` builds from the agent `cwd`: the thread's worktree.
 * - Section: `canopy_context` in its build form (worktree, branch, start commit, the rules).
 * - Hook: `ToolTask.afterTool` warns when a bash call left the node's branch (section 5).
 * - Hook: `ToolTask.beforeTool` runs {@link checkBuildToolCall}, so a `git push` never executes,
 *   and a write outside the worktree or another §11.2 command waits for the user's approval
 *   (`approvals/approval-gate.ts`). Hooks of an extension apply only where it is selected
 *   (`agentHooks`, pi-durable `dist/harness/agent.js:188-197`).
 * - `bash` `prepare` gives the shell the scrubbed environment (`inheritEnv: false`, so no server
 *   secret leaks) and puts `noPushGitEnv` last in the command's environment, with the worktree's
 *   remotes read at each call, so git itself refuses any push that gets past the text check. It runs
 *   the command check again first; a block there fails the call before the shell starts (an ask
 *   passed the gate already).
 *
 * The extension is installed but not selected by default (`HarnessContribution.optionalExtensions`);
 * a build launch selects it on the thread's conversation in place of the `canopy` extension.
 */
import type { WriteSummaryHandler } from "@/features/threads/write-summary";
import { type LandingLocks } from "@/features/feature-roots/merge/landing";
import { createTreeSyncTool } from "@/features/feature-roots/merge/tree-sync-tool";
import type { TreeUpkeep } from "@/features/feature-roots/merge/tree-upkeep";
import type { Context } from "@earendil-works/chord/context";
import {
  defineExtension,
  type DocumentReader,
  type Extension,
  hook,
  type PromptSection,
  ToolTask,
} from "@earendil-works/pi-durable";
import {
  createBashTool,
  createEditTool,
  createReadTool,
  createWriteTool,
} from "@earendil-works/pi-durable/tools";
import { ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import type { Logger } from "pino";
import { listRemotes, noPushGitEnv } from "@/features/build/no-push-env";
import type { CheckQueue } from "@/features/checks/check-queue";
import { createRunCheckTool } from "@/features/checks/run-check-tool";
import type { GateProgressTracker } from "@/features/checks/gate-progress";
import type { TakeDigest } from "@/features/journal/digest";
import type { ReviewManual } from "@/features/checks/manual-review";
import { createFinishTool } from "@/features/journal/finish-tool";
import type { JournalStore } from "@/features/journal/journal-store";
import { createRecordDecisionTool, createTreeRecallTool } from "@/features/journal/journal-tools";
import type { Messaging } from "@/features/journal/messaging/messaging";
import { createMessagingTools } from "@/features/journal/messaging/messaging-tools";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { scrubbedEnv } from "@/lib/git/scrubbed-env";
import { AgentResolves } from "./agent-resolve";
import { approvalGate } from "./approvals/approval-gate";
import { type ApprovalGrants, grantCheck } from "./approvals/approval-grants";
import { createAskUserTools } from "./ask-user";
import { createTodoWriteTool } from "./todo-write-tool";
import { type BuildGuardTarget, checkBuildToolCall, offBranchWarning } from "./build-guard";
import { createCanopyContextSection, type ThreadGraph } from "./canopy-context";
import { createOwnsGuard, type NodeOwns } from "./owns-guard";
import { BUILD_EXTENSION, FEATURE_BUILD_EXTENSION } from "./agent-for";

/**
 * The worktree and base branch of the thread behind `conversationId`, read from committed docs.
 * While an agent resolve is open (FR-M2), the worktree is the feature's integration worktree.
 */
export async function buildGuardTarget(
  read: DocumentReader,
  conversationId: number,
  context: Context,
): Promise<BuildGuardTarget | undefined> {
  const thread = ThreadDocSchema.safeParse(
    await read.snapshot(ThreadDocs, String(conversationId), context),
  );
  if (!thread.success || thread.data.build === undefined) return undefined;
  const root = ThreadDocSchema.safeParse(
    await read.snapshot(ThreadDocs, thread.data.rootId, context),
  );
  const baseBranch = root.success ? root.data.repo?.baseBranch : undefined;
  if (baseBranch === undefined) return undefined;
  const resolving = await read.snapshot(AgentResolves, String(conversationId), context);
  if (resolving !== undefined) return { worktree: resolving.path, baseBranch };
  const { worktree, branch } = thread.data.build;
  return { worktree, baseBranch, nodeBranch: branch };
}

/**
 * A shell an agent edits through: the scrubbed environment only, and no `git push`. Shared by the
 * Build `bash` and the Discuss edit `bash` (tree-roles FR-DE1).
 */
export async function lockDownShell(
  execution: { cwd: string; env: Record<string, string>; inheritEnv?: boolean },
  log: Pick<Logger, "warn">,
  context: Context,
): Promise<void> {
  const remotes = await listRemotes({ repoPath: execution.cwd, context });
  if (remotes.kind === "failed") log.warn({ message: remotes.message }, "git remote failed");
  // No server secrets reach the shell: only the scrubbed allowlist, as the `run` tool gets.
  // The push block goes last, so it replaces any GIT_CONFIG_* entry before it.
  execution.inheritEnv = false;
  // PI_CANOPY_BUILD tells the repo's own tooling that an agent runs this shell (pi-canopy's
  // vitest scope guard lets it run the full suite, as it has no test coordinator).
  execution.env = {
    ...scrubbedEnv(),
    ...execution.env,
    PI_CANOPY_BUILD: "1",
    ...noPushGitEnv({ remotes: remotes.kind === "ok" ? remotes.remotes : [] }),
  };
}

export function createBuildExtension({
  graph,
  log,
  checks,
  gateProgress,
  review,
  digest,
  journal,
  owns = () => undefined,
  messaging,
  landing,
  inPlace,
  upkeep,
  done,
  sections = [],
  protectedPaths = () => [],
  grants,
}: {
  graph: ThreadGraph;
  log: Logger;
  /** The check queue `run_check` sends its commands through (tree workflow U3). */
  checks: CheckQueue;
  /** Where each node's gate is (K4), for the Checking status. */
  gateProgress?: GateProgressTracker;
  /** K8: the reviewer of `acceptManual` bars; set once models exist (`routes`). */
  review?: () => ReviewManual | undefined;
  /** The tree journal `tree_recall` reads (tree workflow C2); undefined until `routes` ran. */
  journal: () => JournalStore | undefined;
  /** C3: a node's journal digest, at the tail of a gate fix. Absent: none. */
  digest?: TakeDigest | undefined;
  /** A node's `owns` and the other owners in its tree (U2c); absent: no owns warnings. */
  owns?: (threadId: string) => NodeOwns | undefined;
  /** C5a: the service behind ask/reply/send; absent: a build node gets no messaging tools. */
  messaging?: () => Messaging;
  /** U4a: the per-branch locks a feature tree's node lands under at `finish`. Absent: no landing. */
  landing?: LandingLocks;
  /** Tree-roles O2: a worktree holding the tree branch that may move with a landing. */
  inPlace?: (path: string) => boolean;
  /** U4b: tree upkeep after a landing, read per landing (set once the harness exists). */
  upkeep?: () => TreeUpkeep | undefined;
  /** K1b: `finish` sets Done through this once the gate passed and the node landed. */
  done?: () => WriteSummaryHandler | undefined;
  /** Sections after the build context, such as `project_context` (AGENTS.md at the worktree). */
  sections?: readonly PromptSection[];
  /** Tree-roles FR-S1: config dir, data dir, `auth.json`; read per call. Default: none. */
  protectedPaths?: () => readonly string[];
  /** Approvals the user granted for the whole tree: a covered call does not ask. */
  grants?: Pick<ApprovalGrants, "covers">;
}): Extension {
  const ownsGuard = createOwnsGuard({
    owns,
    shortId: (id) => graph.shortId(id),
    append: async (entry) => journal()?.append(entry),
  });
  const bash = createBashTool({
    prepare: async (execution, api, context) => {
      const target = await buildGuardTarget(api, api.conversationId, context);
      const decision = await checkBuildToolCall({
        name: "bash",
        args: { command: execution.command },
        target,
        protectedPaths: protectedPaths(),
      });
      if (decision.kind === "blocked") throw new Error(decision.reason);
      if (target?.nodeBranch !== undefined) {
        await ownsGuard.beforeBash({
          key: `${api.conversationId}/${api.callId}`,
          threadId: String(api.conversationId),
          worktree: target.worktree,
        });
      }
      await lockDownShell(execution, log, context);
    },
  });
  return defineExtension({
    name: BUILD_EXTENSION,
    tools: [
      createReadTool(),
      createWriteTool(),
      createEditTool(),
      bash,
      ...createAskUserTools(),
      createFinishTool({
        checks,
        ...(gateProgress === undefined ? {} : { gateProgress }),
        ...(review === undefined ? {} : { review }),
        ...(digest === undefined ? {} : { digest }),
        ...(landing === undefined
          ? {}
          : {
              landing: {
                locks: landing,
                journal,
                ...(inPlace === undefined ? {} : { inPlace }),
                afterLanding: (rootId: string) => void upkeep?.()?.afterLanding(rootId),
              },
            }),
        ...(done === undefined ? {} : { done }),
      }),
      createRunCheckTool(checks),
      createTodoWriteTool(),
      createRecordDecisionTool(),
      createTreeRecallTool(journal),
      ...(messaging === undefined ? [] : createMessagingTools(messaging)),
    ],
    sections: [createCanopyContextSection(graph, "build"), ...sections],
    hooks: [
      hook(ToolTask, {
        beforeTool: async (call, api, context) => {
          const decision = await checkBuildToolCall({
            name: call.name,
            args: call.arguments,
            target: await buildGuardTarget(api, api.conversationId, context),
            protectedPaths: protectedPaths(),
          });
          if (decision.kind === "allowed") return undefined;
          if (decision.kind === "blocked") return { block: decision.reason };
          const subject = call.name === "bash" ? call.arguments.command : call.arguments.path;
          return approvalGate(
            api,
            {
              callId: call.id,
              tool: call.name,
              reason: decision.reason,
              detail: typeof subject === "string" ? subject : "",
            },
            context,
            grantCheck(grants, String(api.conversationId)),
          );
        },
        // Section 5: a node stays on its branch, and a write into another node's `owns` warns.
        // `git checkout x` may restore a file or switch branches, so the text check lets it
        // through and this check of HEAD catches a switch. Warnings go first, so an output
        // filter that trims the tail keeps them.
        afterTool: async (call, result, api, context) => {
          if (call.name !== "bash" && call.name !== "write" && call.name !== "edit") {
            return undefined;
          }
          const target = await buildGuardTarget(api, api.conversationId, context);
          if (target?.nodeBranch === undefined) return undefined;
          const { path } = call.arguments;
          const writes = call.name !== "bash" && result.isError !== true;
          if (call.name !== "bash" && (!writes || typeof path !== "string")) return undefined;
          const warnings = [
            call.name === "bash"
              ? await offBranchWarning({ worktree: target.worktree, nodeBranch: target.nodeBranch })
              : undefined,
            await ownsGuard.after({
              key: `${api.conversationId}/${call.id}`,
              threadId: String(api.conversationId),
              worktree: target.worktree,
              ...(typeof path === "string" && call.name !== "bash" ? { path } : {}),
            }),
          ].filter((warning) => warning !== undefined);
          if (warnings.length === 0) return undefined;
          return {
            ...result,
            output: [{ type: "text", text: warnings.join("\n\n") }, ...(result.output ?? [])],
          };
        },
      }),
    ],
  });
}

/**
 * `tree_sync` (U4b), apart from the Build tools: only a feature tree's Build node has a tree
 * branch to sync from, so `agentFor` adds this extension for `feature_build` alone (I12).
 */
export function createFeatureBuildExtension(): Extension {
  return defineExtension({ name: FEATURE_BUILD_EXTENSION, tools: [createTreeSyncTool()] });
}
