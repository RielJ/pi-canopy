import { z } from "zod";
import { ModelTierSchema } from "./model-tier";
import { AcceptListSchema, AcceptManualListSchema } from "./accept";
import { VerdictTagSchema } from "./thread-doc";
import { HandoffDocSchema } from "./handoff";
import {
  CleanupFeatureResultSchema,
  MergeFeatureResultSchema,
} from "../feature-roots/feature-root";
import { BriefAttachmentSchema, MAX_ATTACHMENTS_PER_NODE } from "./brief-attachments";
import { ExtensionIdSchema, SkillNameSchema } from "./picks";
import { OwnedPathSchema } from "./plan-structure";
import {
  MAX_PLAN_AFTER,
  PlanBranchKeySchema,
  planBranchKey,
  planBranchParent,
  runFirstOutsideSkills,
} from "./plan";
import { TagListInputSchema, TagSchema } from "./tags";
import { ThreadModeSchema } from "./thread-fields";

/**
 * Parameter and result schemas for the pi-canopy agent tools (spec FR-15, FR-16). The server
 * offers the model `z.toJSONSchema(<Args>, { io: "input" })` and parses the call's arguments with
 * the same schema. The result schemas type the tool result's `details`, which the transcript keeps.
 */

const Title = z.string().trim().min(1).max(200);
const Text = z.string().trim().min(1);

export const PROPOSE_THREADS_TOOL_NAME = "propose_threads";
export const WRITE_SUMMARY_TOOL_NAME = "write_summary";
/** Thread-structure FR-L2: a sub-head's one summary for the HEAD once its children settle. */
export const ROLL_UP_TOOL_NAME = "roll_up";
/** Thread-structure FR-R1, FR-R2: a Discuss judge reopens a Done Build node with feedback. */
export const REOPEN_CHILD_TOOL_NAME = "reopen_child";
export const SUGGEST_TAGS_TOOL_NAME = "suggest_tags";
/** Loop factory driver tools (FR-I5, FR-I11). */
export const LAUNCH_PLAN_TOOL_NAME = "launch_plan";
export const PROPOSE_COMPLETE_TOOL_NAME = "propose_complete";
/** A driver splits a request that holds separate features into one driver per feature. */
export const SPLIT_REQUEST_TOOL_NAME = "split_request";
/** Loop factory feature-HEAD tools (FR-M3, FR-M4, FR-M5): its only write tools. */
export const MERGE_FEATURE_TOOL_NAME = "merge_feature";
export const MARK_FEATURE_DONE_TOOL_NAME = "mark_feature_done";
export const CLEANUP_FEATURE_TOOL_NAME = "cleanup_feature";
/** Tree edits: the HEAD and sub-heads restructure the nodes below them. */
export const LIST_NODES_TOOL_NAME = "list_nodes";
export const REMOVE_NODE_TOOL_NAME = "remove_node";
export const MOVE_NODE_TOOL_NAME = "move_node";
export const UPDATE_NODE_TOOL_NAME = "update_node";

/**
 * The `propose_threads` tool-result text once the call has written a pending plan (W12.1). The
 * agent ends its turn after it.
 */
export const PROPOSE_THREADS_RESULT_TEXT =
  "Plan shown to the user. Branches are created only if they press Launch.";

/**
 * The full tool-result text for the plan `planId`. A model reads the text, not `details`, and
 * `launch_plan` needs the planId.
 */
export function proposeThreadsResultText(planId: string, warnings: readonly string[] = []): string {
  const text = `${PROPOSE_THREADS_RESULT_TEXT}\nplanId: ${planId}`;
  if (warnings.length === 0) return text;
  return (
    `${text}\nThe plan breaks these recommendations, so its card asks the user to launch ` +
    `anyway or replan:\n${warnings.map((warning) => `- ${warning}`).join("\n")}\n` +
    "Tell the user why, or propose a new plan that keeps them."
  );
}

/**
 * `PlanParentSchema` as the model writes it: without the `thread` parent's `title`, which the
 * server fills in from its thread list (F48).
 */
const ProposedParentSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("head") }),
  z.strictObject({ kind: z.literal("thread"), threadId: z.string().min(1) }),
  z.strictObject({ kind: z.literal("branch"), key: PlanBranchKeySchema }),
]);

export const ProposedThreadSchema = z.strictObject({
  title: Title.describe("Short title for the branch card."),
  brief: Text.describe(
    "The node's first message: the goal, the acceptance bar, what is out of scope, and the " +
      "context it needs. Name files it needs verbatim in attach instead of pasting them.",
  ),
  attach: z
    .array(BriefAttachmentSchema)
    .max(MAX_ATTACHMENTS_PER_NODE)
    .optional()
    .describe(
      "Files the node needs verbatim, such as prototype code it ports or spec sections it " +
        "quotes. The server stores a copy of each file, or its from-to line range, when the " +
        "plan is written and adds one line per file to the end of the brief (path, range, your " +
        "purpose) that tells the node to open the copy with recall, so you never paste file " +
        "contents into a brief. Give each a purpose. Works for untracked files (.pi/) that the " +
        "node's worktree lacks.",
    ),
  mode: ThreadModeSchema.describe("discuss to explore and decide; build to change code."),
  tags: TagListInputSchema.optional().describe(
    "Tags for the branch: lowercase words joined by -, at most 8.",
  ),
  // ---- loop factory FR-I4 (all optional, so pre-LF calls parse unchanged) ----
  key: PlanBranchKeySchema.optional().describe(
    "Key other nodes of this call use in parent. Default: b1, b2, … in call order.",
  ),
  parent: ProposedParentSchema.optional().describe(
    "Where the node goes: head (default), an existing thread id, or the key of an earlier node " +
      "in this call. Order comes from nesting: a discuss node's children start at once; a build " +
      "node's children start when it is done. A build child continues on its branch; a discuss " +
      "child (no children of its own) reads its branch. To make a node wait for another, nest " +
      "it (or list several in dependsOn); never tell a node that starts at once to wait.",
  ),
  dependsOn: z
    .array(PlanBranchKeySchema)
    .optional()
    .describe(
      "Build nodes only: keys of other nodes in this call that must be done before this one " +
        "starts. Their branches are merged into this node's branch before it starts, so it " +
        "builds on all of their work. Use it when a node needs several siblings' work; for one " +
        "predecessor, nest the node under it instead.",
    ),
  skills: z
    .array(SkillNameSchema)
    .optional()
    .describe("Enabled skills to inline in the node's prompt, in order."),
  runFirst: z
    .array(SkillNameSchema)
    .optional()
    .describe("Skills to run before the brief, like /skill:name. Each is added to skills."),
  extensions: z
    .array(ExtensionIdSchema)
    .optional()
    .describe("Enabled extension ids the node needs on top of the project's set."),
  owns: z
    .array(OwnedPathSchema)
    .optional()
    .describe(
      "Build nodes only, required for them: the repository paths (files or directories, no " +
        "globs) the node changes. Parallel build nodes must own disjoint paths.",
    ),
  askUser: z
    .array(z.string().trim().min(1))
    .optional()
    .describe(
      "Escalation notes: topics this node must ask the user about instead of its parent, such " +
        'as "the public API names". Add one only when the user said they want to decide it.',
    ),
  accept: AcceptListSchema.optional().describe(
    "Build nodes: 1-5 commands that must exit 0 before the node is Done, run in its worktree. " +
      "One command each, scoped to the node's owned paths (pnpm test -- src/feature), with no " +
      "; && | $( backticks, cd or absolute paths.",
  ),
  acceptManual: AcceptManualListSchema.optional().describe(
    "Build nodes: bars no command can check (UI look, copy, docs), judged by a reviewer. Set " +
      "needsYou only for a bar the user must sign off. A build node needs accept, acceptManual " +
      "or both.",
  ),
  review: z
    .boolean()
    .optional()
    .describe("Discuss nodes: a reviewer checks the outcome before it is Done."),
  model: ModelTierSchema.optional().describe(
    'Build nodes: "large" for work the mid model would likely get wrong (subtle concurrency, a ' +
      'wide refactor), "small" for a mechanical edit. Leave it off for the default mid model.',
  ),
});
export type ProposedThread = z.infer<typeof ProposedThreadSchema>;

/**
 * A `split_threads` entry (W12.4): a `propose_threads` entry plus `dependsOnTitles`, without the
 * plan-only `dependsOn` and `attach`. A split creates flat sibling drafts with no plan tree, so it
 * orders them by sibling dependency.
 */
export const SplitThreadSchema = ProposedThreadSchema.omit({
  dependsOn: true,
  attach: true,
}).extend({
  dependsOnTitles: z
    .array(Title)
    .optional()
    .describe(
      "Titles of sibling branches that must be Done first: branches in this call or already in " +
        "your open fork group. Exact titles.",
    ),
});
export type SplitThread = z.infer<typeof SplitThreadSchema>;

/** The plan key of the node at `index` (0-based): its own `key`, else `planBranchKey(index)`. */
export function proposedThreadKey(thread: Pick<ProposedThread, "key">, index: number): string {
  return thread.key ?? planBranchKey(index);
}

/**
 * FR-I4 holds `runFirst` ⊆ `skills`. A node that names a `runFirst` skill means to load it, so the
 * missing names are added to `skills` instead of rejecting a call that can take minutes to write.
 */
function withRunFirstSkills<
  T extends { skills?: string[] | undefined; runFirst?: string[] | undefined },
>(thread: T): T {
  const missing = [...new Set(runFirstOutsideSkills(thread))];
  return missing.length === 0
    ? thread
    : { ...thread, skills: [...(thread.skills ?? []), ...missing] };
}

/**
 * FR-I4 checks across one call: unique keys, earlier-node parents, and `dependsOn` on build nodes
 * naming other nodes of the call (the plan schema rejects cycles).
 */
function checkProposedNodes(threads: readonly ProposedThread[], ctx: z.RefinementCtx): void {
  const all = new Set(threads.map((thread, i) => proposedThreadKey(thread, i)));
  threads.forEach((thread, i) => {
    const deps = thread.dependsOn ?? [];
    if (deps.length > 0 && thread.mode !== "build") {
      ctx.addIssue({
        code: "custom",
        message: "dependsOn is for build nodes; nest a discuss node under the node it waits for",
        path: [i, "dependsOn"],
      });
    }
    deps.forEach((key, j) => {
      if (!all.has(key)) {
        ctx.addIssue({
          code: "custom",
          message: `dependsOn "${key}" is not a node in this call`,
          path: [i, "dependsOn", j],
        });
      }
    });
  });
  const keys = new Set<string>();
  threads.forEach((thread, i) => {
    const key = proposedThreadKey(thread, i);
    if (keys.has(key)) {
      ctx.addIssue({ code: "custom", message: `duplicate key "${key}"`, path: [i, "key"] });
    }
    const parent = planBranchParent(thread);
    if (parent.kind === "branch" && !keys.has(parent.key)) {
      ctx.addIssue({
        code: "custom",
        message: `parent "${parent.key}" is not an earlier node in this call`,
        path: [i, "parent"],
      });
    }
    keys.add(key);
  });
}

const uniqueTitles = (threads: readonly { readonly title: string }[]) =>
  new Set(threads.map((t) => t.title)).size === threads.length;
const UNIQUE_TITLES = { message: "titles must be unique within one call" };

/**
 * `propose_threads` arguments (FR-15): a plan tree. Order comes from `parent`
 * (thread-structure FR-P1), plus `dependsOn` for a build node that needs several nodes' work.
 */
export const ProposeThreadsArgsSchema = z.strictObject({
  threads: z
    .array(ProposedThreadSchema)
    .min(1)
    .transform((threads) => threads.map(withRunFirstSkills))
    .refine(uniqueTitles, UNIQUE_TITLES)
    .superRefine(checkProposedNodes),
  after: z
    .array(z.string().trim().min(1))
    .min(1)
    .max(MAX_PLAN_AFTER)
    .optional()
    .describe(
      "Drivers only: planIds of your other plans whose trees must merge before this tree starts. " +
        "Launch those plans first. Omit when this tree can start at once.",
    ),
});
export type ProposeThreadsArgs = z.infer<typeof ProposeThreadsArgsSchema>;

/**
 * `split_threads` arguments (W12.4). Titles are unique within one call so `dependsOnTitles`
 * resolves without ambiguity (`resolveDependsOnTitles`).
 */
export const SplitThreadsArgsSchema = z.strictObject({
  threads: z
    .array(SplitThreadSchema)
    .min(1)
    .transform((threads) => threads.map(withRunFirstSkills))
    .refine(uniqueTitles, UNIQUE_TITLES)
    .superRefine(checkProposedNodes),
});
export type SplitThreadsArgs = z.infer<typeof SplitThreadsArgsSchema>;

/**
 * `propose_threads` result `details` while the tool still creates DRAFT branches directly (M2).
 * The M5 plan flow returns `ProposePlanResultSchema` instead; this schema goes once the server
 * switches. A replay after a crash returns the same ids (found by `api.taskId`).
 */
export const ProposeThreadsResultSchema = z.object({
  /** The fork group the branches joined. */
  forkGroupId: z.string().min(1),
  threads: z.array(z.object({ threadId: z.string().min(1), title: z.string() })).min(1),
});
export type ProposeThreadsResult = z.infer<typeof ProposeThreadsResultSchema>;

/**
 * `propose_threads` result `details` in the plan flow (W12, FR-15): the pending plan it wrote.
 * Branch keys are `planBranchKey(i)` in call order; `dependsOnTitles` become `branch` dependencies
 * (titles in the call) or `thread` dependencies (titles of branches already in the open fork
 * group). A replay after a crash (same `api.taskId`) returns the same plan and writes nothing.
 */
export const ProposePlanResultSchema = z.object({
  planId: z.string().min(1),
  branches: z.array(z.object({ key: PlanBranchKeySchema, title: z.string() })).min(1),
  /** W12.6: the policy rules the plan breaks. Its card asks the user to launch anyway or replan. */
  warnings: z.array(z.string()).optional(),
});
export type ProposePlanResult = z.infer<typeof ProposePlanResultSchema>;

/**
 * `suggest_tags` arguments (FR-11a): tags the agent suggests for its own thread. Input is
 * normalised like user input; still-invalid tags fail the call.
 */
export const SuggestTagsArgsSchema = z.strictObject({
  tags: TagListInputSchema.pipe(z.array(TagSchema).min(1)).describe(
    "1 to 8 tags for this thread: lowercase words joined by -, e.g. auth-flow.",
  ),
});
export type SuggestTagsArgs = z.infer<typeof SuggestTagsArgsSchema>;

/**
 * `suggest_tags` result `details`. `added` joined `suggestedTags`; `skipped` were already in
 * `tags` or `suggestedTags`, or were dismissed by the user (never suggested again).
 */
export const SuggestTagsResultSchema = z.object({
  added: z.array(TagSchema),
  skipped: z.array(TagSchema),
  /** The thread's `suggestedTags` after the call. */
  suggestedTags: z.array(TagSchema),
});
export type SuggestTagsResult = z.infer<typeof SuggestTagsResultSchema>;

/** `write_summary` arguments (FR-16). Used only in the completion turn. */
export const WriteSummaryArgsSchema = z.strictObject({
  summary: Text.describe(
    "The branch result: decisions, open questions, and for build threads the branch name, " +
      "commits, and changed files.",
  ),
});
export type WriteSummaryArgs = z.infer<typeof WriteSummaryArgsSchema>;

/**
 * `roll_up` arguments (thread-structure FR-L2). Offered to a sub-head of a HEAD-led feature when
 * its children settle; the call marks the sub-head Done with this summary and sends it up.
 */
export const RollUpArgsSchema = z.strictObject({
  summary: Text.describe(
    "Your area's result for the HEAD: what each child delivered, what was decided, and what is " +
      "still open. Call it only when the results meet your area's acceptance bar.",
  ),
});
export type RollUpArgs = z.infer<typeof RollUpArgsSchema>;

/** `reopen_child` arguments (thread-structure FR-R1, FR-R2). */
export const ReopenChildArgsSchema = z.strictObject({
  threadId: z.string().min(1).describe("The id of the Done Build node that failed your judgment."),
  tag: VerdictTagSchema.describe(
    "Why it failed: tests (tests fail or are missing), acceptance (misses the acceptance bar), " +
      "scope (changed what it does not own, or left out what it owns), build (does not build).",
  ),
  feedback: Text.describe(
    "What is wrong and what done looks like. The node reads it and fixes it.",
  ),
});
export type ReopenChildArgs = z.infer<typeof ReopenChildArgsSchema>;

const NodeRef = z
  .string()
  .trim()
  .min(1)
  .describe("A node in your subtree: its thread:<id> from list_nodes, or the bare id.");

/** `list_nodes` arguments (tree edits): none; it lists the caller's subtree. */
export const ListNodesArgsSchema = z.strictObject({});
export type ListNodesArgs = z.infer<typeof ListNodesArgsSchema>;

/** `remove_node` arguments (tree edits). */
export const RemoveNodeArgsSchema = z.strictObject({
  threadId: NodeRef,
  reason: Text.describe("Why the node is no longer needed. The user sees it on the dropped node."),
});
export type RemoveNodeArgs = z.infer<typeof RemoveNodeArgsSchema>;

/** `move_node` arguments (tree edits). */
export const MoveNodeArgsSchema = z.strictObject({
  threadId: NodeRef,
  parentId: NodeRef.describe(
    "The new parent: yourself or a node in your subtree, not the moved node or one below it.",
  ),
});
export type MoveNodeArgs = z.infer<typeof MoveNodeArgsSchema>;

/** `update_node` arguments (tree edits): at least one of title, brief, dependsOn, owns. */
export const UpdateNodeArgsSchema = z
  .strictObject({
    threadId: NodeRef,
    title: Title.optional(),
    brief: Text.optional().describe(
      "The whole new brief. A node that has not started starts from it; a started one gets it as " +
        "its next message.",
    ),
    dependsOn: z
      .array(NodeRef)
      .optional()
      .describe("Every node it waits for, replacing the old list. [] waits for none."),
    owns: z
      .array(OwnedPathSchema)
      .min(1)
      .optional()
      .describe(
        "Repo paths to add to a Build node's owns (files or folders, relative to the repo root). " +
          "Use it when the node's fix needs a file outside what it owns, instead of removing it " +
          "and proposing a new node. A path another node owns becomes shared: a write by either " +
          "warns the other.",
      ),
  })
  .refine(
    (args) =>
      args.title !== undefined ||
      args.brief !== undefined ||
      args.dependsOn !== undefined ||
      args.owns !== undefined,
    { message: "Give at least one of title, brief, dependsOn, owns" },
  );
export type UpdateNodeArgs = z.infer<typeof UpdateNodeArgsSchema>;

/** `write_summary` result `details`: the summary as stored in `ThreadDoc.summary`. */
export const WriteSummaryResultSchema = z.object({ summary: z.string().min(1) });
export type WriteSummaryResult = z.infer<typeof WriteSummaryResultSchema>;

/**
 * `launch_plan` arguments (FR-I5), drivers only. Fails unless the plan is pending and a user
 * message follows the `propose_threads` call that wrote it; the failure text tells the agent to
 * ask for approval.
 *
 * `brief` is the handoff doc (thread-structure FR-H1), required on the plan's first launch: the
 * feature root's title and its HEAD's first entry. Later launches ignore it.
 */
export const LaunchPlanArgsSchema = z.strictObject({
  planId: z.string().min(1).describe("The planId from your propose_threads result."),
  brief: HandoffDocSchema.optional().describe(
    "The handoff doc, written by you. Required on the plan's first launch. It is all the " +
      "feature's HEAD learns from this discussion.",
  ),
});
export type LaunchPlanArgs = z.infer<typeof LaunchPlanArgsSchema>;

/** `launch_plan` result `details`: the feature root and the thread created per branch key. */
export const LaunchPlanResultSchema = z.object({
  planId: z.string().min(1),
  featureRootId: z.string().min(1),
  /** The driver's wave count after this launch (FR-I7). */
  wave: z.int().min(1),
  threadIds: z.record(PlanBranchKeySchema, z.string().min(1)),
});
export type LaunchPlanResult = z.infer<typeof LaunchPlanResultSchema>;

/** `propose_complete` arguments (FR-I11), drivers only: shows the Feature complete confirm card. */
export const ProposeCompleteArgsSchema = z.strictObject({
  summary: Text.describe("What shipped, commits per branch, and open questions."),
});
export type ProposeCompleteArgs = z.infer<typeof ProposeCompleteArgsSchema>;

/** `propose_complete` result `details`: the card waits for your confirm. */
export const ProposeCompleteResultSchema = z.object({ summary: z.string().min(1) });
export type ProposeCompleteResult = z.infer<typeof ProposeCompleteResultSchema>;

/** The most parts one `split_request` makes: the driver's own part and up to four new drivers. */
export const SPLIT_PARTS_MAX = 5;

/** One feature of a split request: its title and the brief its driver starts from. */
export const SplitPartSchema = z.strictObject({
  title: Title.describe("The feature's name, e.g. Receipt printer."),
  brief: Text.describe(
    "What this feature is and what you and the user already decided about it. Its driver " +
      "starts from this text alone.",
  ),
});
export type SplitPart = z.infer<typeof SplitPartSchema>;

/**
 * `split_request` arguments, drivers only. The first part stays with the calling driver; each
 * other part becomes a new driver in the project's Grow root, which plans and launches its own
 * tree. The call waits for the user's approval.
 */
export const SplitRequestArgsSchema = z.strictObject({
  parts: z
    .array(SplitPartSchema)
    .min(2)
    .max(SPLIT_PARTS_MAX)
    .describe("The separate features, 2 to 5. The first stays with you."),
});
export type SplitRequestArgs = z.infer<typeof SplitRequestArgsSchema>;

const STAYS_HERE = " (stays here)";
const NEW_DRIVER = " → new driver";

/** The approval card's detail of a split: one line per part, the first one staying here. */
export function splitDetail(parts: readonly SplitPart[]): string {
  return parts
    .map((part, index) => `${part.title}${index === 0 ? STAYS_HERE : NEW_DRIVER}`)
    .join("\n");
}

/** The parts a {@link splitDetail} lists, for the split card. */
export function splitDetailParts(
  detail: string,
): readonly { readonly title: string; readonly stays: boolean }[] {
  return detail
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      if (line.endsWith(STAYS_HERE))
        return { title: line.slice(0, -STAYS_HERE.length), stays: true };
      const title = line.endsWith(NEW_DRIVER) ? line.slice(0, -NEW_DRIVER.length) : line;
      return { title, stays: false };
    });
}

/** `split_request` result `details`: the new driver per part after the first, in order. */
export const SplitRequestResultSchema = z.object({
  drivers: z.array(z.object({ title: z.string().min(1), threadId: z.string().min(1) })),
});
export type SplitRequestResult = z.infer<typeof SplitRequestResultSchema>;

/** `merge_feature` arguments (FR-M3): none. Feature HEADs only. */
export const MergeFeatureArgsSchema = z.strictObject({});
export type MergeFeatureArgs = z.infer<typeof MergeFeatureArgsSchema>;

/**
 * `mark_feature_done` arguments (thread-structure FR-L4): the HEAD of a HEAD-led feature marks it
 * done. Merge into base then waits for the user's click.
 */
export const MarkFeatureDoneArgsSchema = z.strictObject({
  summary: Text.describe(
    "The feature summary in three parts, in this order: 1. What shipped, one line per part. " +
      "2. Commits per branch: each node's branch, then its commits (short sha and subject). " +
      '3. Open questions: what is unresolved, dropped, or left for later, or "None".',
  ),
});
export type MarkFeatureDoneArgs = z.infer<typeof MarkFeatureDoneArgsSchema>;

/** `merge_feature` result `details`, as `POST /roots/:id/merge-feature`. */
export const MergeFeatureToolResultSchema = MergeFeatureResultSchema;

/** `cleanup_feature` arguments (FR-M4). `keep: true` only hides the offer. Feature HEADs only. */
export const CleanupFeatureArgsSchema = z.strictObject({
  keep: z
    .boolean()
    .optional()
    .describe("true to keep every worktree and branch and only hide the offer."),
});
export type CleanupFeatureArgs = z.infer<typeof CleanupFeatureArgsSchema>;

/** `cleanup_feature` result `details`, as `POST /roots/:id/cleanup`. */
export const CleanupFeatureToolResultSchema = CleanupFeatureResultSchema;
