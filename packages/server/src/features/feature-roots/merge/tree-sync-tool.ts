/**
 * Tree workflow U4b: `tree_sync` merges the current tip of a Build node's tree branch into its
 * worktree mid-build, for example when it needs code a blocker landed. It never pulls from other
 * branches, so a node stays isolated until it asks. A conflict is the node's to resolve, as at
 * `finish`: a dependency-only conflict is settled by the server (`dependency-merge.ts`), anything
 * else is left marked in the worktree. The node resolves it and calls `tree_sync` or `finish`
 * again; both conclude the open merge.
 *
 * Without the tool a node gets the tip at `finish` anyway; `tree_sync` only moves that earlier.
 */
import { defineTool, type ToolRegistration } from "@earendil-works/pi-durable";
import { ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { defaultGit, type Git, guarded, must } from "./feature-git";
import { landingTargetOf, mergeTip, stageResolved } from "./landing";

export const TREE_SYNC_TOOL_NAME = "tree_sync";

/** The most changed files the reply lists by name. */
const LISTED_FILES = 20;

function text(value: string, isError = false) {
  return { output: [{ type: "text" as const, text: value }], isError };
}

function headOf(git: Git, worktree: string) {
  return guarded(async () => (await must(git, worktree, ["rev-parse", "HEAD"])).trim());
}

function changedBetween(git: Git, worktree: string, from: string) {
  return guarded(async () =>
    (await must(git, worktree, ["diff", "--name-only", "-z", from, "HEAD"]))
      .split("\0")
      .filter((file) => file.length > 0),
  );
}

/** What the node reads after a clean merge. */
export function syncedText(input: {
  readonly branch: string;
  readonly tip: string;
  readonly files: readonly string[];
}): string {
  const { branch, tip, files } = input;
  if (files.length === 0)
    return `Your worktree already has the latest ${branch} (${tip.slice(0, 7)}).`;
  const listed = files.slice(0, LISTED_FILES).map((file) => `- ${file}`);
  const more = files.length > LISTED_FILES ? [`- and ${files.length - LISTED_FILES} more`] : [];
  return [
    `Merged ${branch} at ${tip.slice(0, 7)} into your worktree. ${files.length} files changed:`,
    ...listed,
    ...more,
  ].join("\n");
}

/** What the node reads when the merge stopped on a conflict. */
export function conflictedText(input: {
  readonly branch: string;
  readonly files: readonly string[];
  readonly reason?: string;
}): string {
  const lines = [
    `Merging ${input.branch} stopped on a conflict in:`,
    ...input.files.map((file) => `- ${file}`),
  ];
  if (input.reason !== undefined) lines.push(input.reason);
  lines.push(
    "Resolve the conflict markers in these files, then call tree_sync or finish again. " +
      "Either one concludes the merge.",
  );
  return lines.join("\n");
}

export function createTreeSyncTool(options: { readonly git?: Git } = {}): ToolRegistration {
  return defineTool({
    name: TREE_SYNC_TOOL_NAME,
    description:
      "Feature Build nodes only: merge the latest tree branch into your worktree now, for example when you need code " +
      "another node landed. Optional: finish merges it anyway. Commit or stash your work first.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
    replay: "safe",
    execute: async (_args, api, context) => {
      const git = options.git ?? defaultGit(context);
      const threadId = String(api.conversationId);
      const parsed = ThreadDocSchema.safeParse(await api.snapshot(ThreadDocs, threadId, context));
      const thread = parsed.success ? parsed.data : undefined;
      if (thread?.build === undefined) return text("tree_sync works only in a Build node.", true);
      const root = ThreadDocSchema.safeParse(
        await api.snapshot(ThreadDocs, thread.rootId, context),
      );
      const target = root.success ? landingTargetOf(thread, root.data) : undefined;
      if (target === undefined) {
        return text(
          "This node has no tree branch to sync from: it is not in a feature tree, or it " +
            "builds on the tree branch itself.",
          true,
        );
      }
      const { worktree } = thread.build;
      const open = await stageResolved({ worktree, git });
      if (open.kind !== "checked")
        return text(`Could not read the open merge: ${open.message}`, true);
      if (open.unresolved.length > 0) {
        return text(conflictedText({ branch: target.branch, files: open.unresolved }), true);
      }
      const before = await headOf(git, worktree);
      if (typeof before !== "string") return text(`Could not read HEAD: ${before.message}`, true);
      const merged = await mergeTip({ worktree, target, git });
      if (merged.kind === "conflict") {
        return text(
          conflictedText({
            branch: target.branch,
            files: merged.files,
            ...(merged.reason === undefined ? {} : { reason: merged.reason }),
          }),
          true,
        );
      }
      if (merged.kind !== "merged") {
        return text(`Could not merge the latest ${target.branch}: ${merged.message}`, true);
      }
      const files = await changedBetween(git, worktree, before);
      if (!Array.isArray(files)) {
        return text(`Merged ${target.branch}, but could not list the changes: ${files.message}`);
      }
      return text(syncedText({ branch: target.branch, tip: merged.tip, files }));
    },
  });
}
