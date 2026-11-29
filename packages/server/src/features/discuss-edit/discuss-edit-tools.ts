/**
 * The `canopy-discuss-edit` extension (tree-roles FR-DE1): `write`, `edit` and `bash` in a
 * Discuss run, without switching to Build. `agentFor` selects it for the roles that edit.
 *
 * - `ToolTask.beforeTool` creates the node's edit worktree on the first edit (FR-DE2), then runs
 *   the Build guard ({@link checkBuildToolCall}) against it: `git push` never runs, and a write
 *   outside the worktree waits for the user's approval.
 * - Each tool runs pi-durable's own implementation with an environment rooted at the worktree. A
 *   Discuss conversation has no agent `cwd`, so the host builds none for it.
 * - `bash` gets the Build shell's lockdown (`lockDownShell`).
 * - `ToolTask.afterTool` warns when a bash call left the edit branch.
 */
import type { Context } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import {
  defineExtension,
  type Extension,
  hook,
  ToolTask,
  type ToolRegistration,
} from "@earendil-works/pi-durable";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { createBashTool, createEditTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import type { Logger } from "pino";
import { DISCUSS_EDIT_EXTENSION } from "@/features/runs/agent-for";
import { approvalGate } from "@/features/runs/approvals/approval-gate";
import { checkBuildToolCall, offBranchWarning } from "@/features/runs/build-guard";
import { lockDownShell } from "@/features/runs/build-tools";
import { scrubbedEnv } from "@/lib/git/scrubbed-env";
import type { DiscussEditRecord, EditWorktrees } from "./edit-worktree";

const EDIT_TOOLS: ReadonlySet<string> = new Set(["write", "edit", "bash"]);

function guardTarget(edit: DiscussEditRecord) {
  return { worktree: edit.worktree, baseBranch: edit.target, nodeBranch: edit.branch };
}

/** `inner`, run in the caller's edit worktree. `beforeTool` made sure it exists. */
function inWorktree<P extends object, D extends JsonValue>(
  inner: ToolRegistration<P, D>,
  edits: EditWorktrees,
): ToolRegistration<P, D> {
  return {
    ...inner,
    async execute(args, api, context) {
      const edit = edits.current(String(api.conversationId));
      if (edit === undefined) throw new Error("This node has no edit worktree.");
      const env = new NodeExecutionEnv({ cwd: edit.worktree, shellEnv: scrubbedEnv() });
      return inner.execute(args, { ...api, env }, context);
    },
  };
}

export function createDiscussEditExtension({
  edits,
  log,
  context: serverContext,
  protectedPaths = () => [],
}: {
  edits: EditWorktrees;
  log: Pick<Logger, "warn">;
  context: Context;
  /** Tree-roles FR-S1: config dir, data dir, `auth.json`; read per call. */
  protectedPaths?: () => readonly string[];
}): Extension {
  const bash = createBashTool({
    prepare: async (execution) => {
      await lockDownShell(execution, log, serverContext);
    },
  });
  return defineExtension({
    name: DISCUSS_EDIT_EXTENSION,
    tools: [
      inWorktree(createWriteTool(), edits),
      inWorktree(createEditTool(), edits),
      inWorktree(bash, edits),
    ],
    hooks: [
      hook(ToolTask, {
        beforeTool: async (call, api, context) => {
          if (!EDIT_TOOLS.has(call.name)) return undefined;
          const ensured = await edits.ensure(String(api.conversationId));
          if (ensured.kind === "refused") return { block: ensured.reason };
          const decision = await checkBuildToolCall({
            name: call.name,
            args: call.arguments,
            target: guardTarget(ensured.edit),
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
          );
        },
        afterTool: async (call, result, api) => {
          if (call.name !== "bash") return undefined;
          const edit = edits.current(String(api.conversationId));
          if (edit === undefined) return undefined;
          const warning = await offBranchWarning({
            worktree: edit.worktree,
            nodeBranch: edit.branch,
          });
          if (warning === undefined) return undefined;
          return { ...result, output: [{ type: "text", text: warning }, ...(result.output ?? [])] };
        },
      }),
    ],
  });
}
