/**
 * What the node runtime gives each pi node's session (option1-rewrite.md slice 32): the canopy
 * tools of its role as proxy descriptors, its guard policy, and a `canopy.tool` handler that runs
 * calls through the {@link ToolRouter}, so a replayed call returns its logged result.
 *
 * After a `request_tool` call succeeds, the node's policy goes to its open session again
 * (`pushPolicy`), so the tools the user turned on reach the run's next model request.
 */
import type { TreeReader } from "@/features/engine/ports/tree-store";
import { toToolDescriptor } from "@/features/engine/tools/canopy-tool";
import type { ToolRouter } from "@/features/engine/tools/tool-router";
import type { NodeRuntimeOptions } from "../nodes/node-runtime";
import { gitKey, PiGitDocs } from "../worktrees/node-git";
import { grantKey, PiToolGrantDocs, REQUEST_TOOL_NAME } from "./request-tool";
import type { PiToolList } from "./tool-list";

export function piNodeTooling({
  list,
  router,
  docs,
  now,
  pushPolicy,
}: {
  readonly list: PiToolList;
  /** Where a build node's `pi.git` doc is: its branches go into its policy. */
  readonly docs: TreeReader;
  /** Read per call: the router is built after the runtime it reaches nodes through. */
  readonly router: () => ToolRouter;
  readonly now: () => number;
  /** Sends the node's current policy to its open session; a closed node gets it when it opens. */
  readonly pushPolicy?: (nodeId: string) => Promise<void>;
}): Required<Pick<NodeRuntimeOptions, "tools" | "policy" | "handler">> {
  return {
    tools: (row) => list.canopyTools(row.role).map(toToolDescriptor),
    policy: async (row) => {
      if (row.cwd === undefined) return undefined;
      const node = await docs.node(row.id);
      const git =
        node === undefined ? undefined : await docs.read(PiGitDocs, gitKey(node.treeId, row.id));
      const grant =
        node === undefined
          ? undefined
          : await docs.read(PiToolGrantDocs, grantKey(node.treeId, row.id));
      // A Discuss child that moved into its own worktree (`start_editing`) has one; before the
      // move its doc names a folder it is not in yet, and its folder is still its parent's.
      const branches =
        git?.worktree === undefined || git.worktree.path !== row.cwd
          ? undefined
          : { baseBranch: git.worktree.base, nodeBranch: git.branch };
      return list.policy({
        role: row.role,
        parentId: row.parentId,
        cwd: row.cwd,
        ...(branches === undefined ? {} : { git: branches }),
        ...(grant === undefined ? {} : { granted: grant.tools }),
      });
    },
    handler: (row) => ({
      tool: async (request) => {
        const result = await router().call({
          name: request.name,
          rawArgs: request.args,
          call: { nodeId: row.id, toolCallId: request.toolCallId, now },
        });
        if (request.name === REQUEST_TOOL_NAME && !result.isError) await pushPolicy?.(row.id);
        return {
          content: [...result.content],
          isError: result.isError,
          ...(result.details === undefined ? {} : { details: result.details }),
        };
      },
    }),
  };
}
