/**
 * The Improve driver extension (FR-I3): a driver-only prompt section with the project's enabled
 * skills and extensions and the feature-driver instructions. Also the driver's `propose_threads`
 * check (FR-I4), which the threads feature calls through `createProposePlan({ check })`.
 *
 * Byte stability (context-economy-port skill): as the `skills` section, the text is a run snapshot
 * (`createRunSnapshots`), so a catalog change mid-run takes effect on the next run. It is dropped
 * in `afterRun` and, since a failed or aborted run has no `afterRun`, in the participant's
 * `runEnded`, which the runs feature calls after every run (F58).
 */
import { defineExtension, GenerationTask, hook, section } from "@earendil-works/pi-durable";
import { createRunSnapshots, type RunParticipant } from "@/features/runs/run-snapshots";
import type { ProposeCheck } from "@/features/threads/forks/propose-threads";
import type { ThreadProjection } from "@/features/threads/views/projection";
import { isHeadLed } from "@pi-canopy/shared/threads/thread-role";
import { isDriver } from "../start";
import { checkDriverPlan, type DriverCatalog } from "./catalog";
import { createDriverTools, type DriverToolOptions } from "./driver-tools";
import { createSplitGate, createSplitRequestTool, type SplitRequestOptions } from "./split-request";
import { DRIVER_EXTENSION } from "@/features/runs/agent-for";

/** Section keys must match `/^[a-z][a-z0-9_-]*$/` (Durable `harness/registry.ts`). */
export const DRIVER_SECTION_KEY = "feature_driver";

/**
 * The driver's instructions. Field rules (what a brief holds, `owns`, `parent` nesting, the
 * handoff doc's parts, `askUser`) live in the tool schemas; this text keeps the reasoning.
 */
const DISCUSSION_LINES = [
  "You are a feature driver and the user's thinking partner. The discussion comes first.",
  "Each turn, answer the user's question in your first sentence, give your opinion and why, name",
  "the trade-offs, ask the one or two questions that matter most next, and end your turn.",
  "Disagree when you think the user is wrong.",
  "Read code only when your answer depends on how it works now. Before your first tool call in a",
  "turn, write one line saying what you are checking and why. Keep reads few; when unsure, answer",
  "with what you know and say what you have not checked.",
  "Use ask_user only to choose between concrete options, after giving your reasoning in prose.",
  "Ask open questions in prose.",
  "When a request holds separate features that would each ship and be reviewed on their own,",
  "call split_request; the user approves the split on a card. You keep the first part, and each",
  "other part gets its own driver and tree. Steps of one feature are nodes in one plan, not a split.",
];

/** Drafting, launching and completing the feature: only until its HEAD leads it (FR-P2). */
const PLANNING_LINES = [
  "Once the discussion settles on a concrete piece of work, search_tasks for a matching task and",
  "take_task it, or file_task one with take: true, before your first launch_plan.",
  "When the feature is clear, ask: Want me to draft the plan? After a yes, call propose_threads",
  "with a tree of nodes. Pick skills, runFirst skills and extensions only from the lists below.",
  "How to split the work:",
  "- A node is one reviewable change. Split only so that parts can run in parallel or get their",
  "  own review gate; serial work on one area is one node with steps.",
  "- Build nodes that run in parallel own different paths. When two need the same path, nest one",
  "  under the other or move the shared part into its own node.",
  "- Discuss sub-heads sit directly under head. A discuss node under a build node waits for it",
  "  and starts when it is Done, reading its branch; it has no children. Use nesting for every",
  "  wait: never write a brief that starts at once and tells the node to wait for another.",
  "  A build node that needs the work of several siblings lists their keys in dependsOn: it",
  "  starts when all are Done, with their branches merged in. Use it instead of a second launch.",
  "  A chain of build nodes, each under the one before, is at most 3 long.",
  "- When the work covers more than one area, or needs more than 5 build nodes, group the nodes",
  "  of each area under a discuss sub-head. At most 5 build nodes sit directly under head.",
  "- A node has at most 4 children, and a sub-head groups at least 2 nodes.",
  "- Every build node carries its acceptance bar: accept commands the server runs before the node",
  "  is Done, scoped to the node's own paths (its test files, not the whole suite), and",
  "  acceptManual only for what no command can check, such as how a screen looks.",
  "- Never paste file contents into a brief. A node that needs prototype code or spec text",
  "  verbatim lists the files, with from-to line ranges, in attach; the server copies them in.",
  "  Pasting spends your output budget and has cut whole plans off.",
  "- A node's parent answers its questions. Scope and acceptance-bar changes, credentials, and",
  "  actions outside the repository go to the user.",
  "Never launch without approval: after proposing, end your turn. Call launch_plan only after a",
  "clear yes; a reply that asks for changes or says no is not one, so revise and propose again.",
  "On a plan's first launch, pass launch_plan a brief: the handoff doc. It is all the feature's",
  "HEAD learns from this discussion, so write it from what you and the user decided.",
  "When every part has shipped, call propose_complete.",
];

const FILING_LINES = [
  "When you find a bug, or a question outside this feature, search_tasks first; if nothing",
  "matches, file it with file_task (kind bug or question) and keep driving the feature.",
];

/**
 * Tree-roles FR-P2: once the HEAD leads, `launch_plan` and `propose_complete` refuse for this
 * feature (`HEAD_LEADS_FEATURE`, `HEAD_MARKS_DONE`), so the text stops asking for them.
 */
function ledLines(headId: string): string[] {
  return [
    `Your plan launched. Its HEAD (thread:${headId}) leads it now: the work in the tree, its ` +
      "edits, its checks and marking it done go through the HEAD. Answer the user's questions " +
      "about the feature and watch its progress; point the user to the HEAD for changes. Work " +
      "outside this feature needs a new driver.",
  ];
}

/**
 * Pure: the driver section text (FR-I3). `headId`: the HEAD that leads the driver's launched
 * feature. The user may launch the plan card from the UI, and the driver's own transcript then
 * still ends at "waiting for your yes".
 */
export function renderDriverSection(
  catalog: DriverCatalog,
  { headId }: { readonly headId?: string } = {},
): string {
  const skills =
    catalog.skills.length === 0
      ? ["(none)"]
      : catalog.skills.map((skill) => `- ${skill.name}: ${skill.description}`);
  const extensions =
    catalog.extensions.length === 0
      ? ["(none)"]
      : catalog.extensions.map(({ id, description }) =>
          description === undefined ? `- ${id}` : `- ${id}: ${description}`,
        );
  // The skill and extension lists are for drafting a plan, which ends once the HEAD leads.
  if (headId !== undefined) {
    return [
      "<feature_driver>",
      ...DISCUSSION_LINES,
      ...ledLines(headId),
      ...FILING_LINES,
      "</feature_driver>",
    ].join("\n");
  }
  return [
    "<feature_driver>",
    ...DISCUSSION_LINES,
    ...PLANNING_LINES,
    ...FILING_LINES,
    "",
    "Skills enabled for this project:",
    ...skills,
    "",
    "Extensions enabled for this project:",
    ...extensions,
    "</feature_driver>",
  ].join("\n");
}

type DriverProjection = Pick<ThreadProjection, "ready" | "thread" | "threads">;

export type DriverOptions = {
  readonly projection: () => DriverProjection;
  /** The enabled skills and extensions of a project, read now (see `driverCatalog`). */
  readonly catalog: (projectId: string) => Promise<DriverCatalog>;
};

/** The project id of a driver thread, or undefined for any other thread. */
function driverProject(projection: DriverProjection, threadId: string): string | undefined {
  if (!isDriver(projection, threadId)) return undefined;
  const thread = projection.thread(threadId);
  return thread === undefined ? undefined : projection.thread(thread.doc.rootId)?.doc.projectId;
}

/** FR-I4: a driver's plan is checked against its project; other callers pass. */
export function createDriverProposeCheck({ projection, catalog }: DriverOptions): ProposeCheck {
  return async ({ callerId, branches }) => {
    const built = projection();
    await built.ready();
    const projectId = driverProject(built, callerId);
    if (projectId === undefined) return null;
    const featureRootId = built.thread(callerId)?.doc.featureRootId;
    const featureThreads = new Set(
      featureRootId === undefined
        ? []
        : built
            .threads()
            .filter((t) => t.doc.rootId === featureRootId && t.doc.deletedAt === undefined)
            .map((t) => t.id),
    );
    return checkDriverPlan({ branches, catalog: await catalog(projectId), featureThreads });
  };
}

export type DriverExtensionOptions = DriverOptions & {
  /** `launch_plan` and `propose_complete` (FR-I5, FR-I11): the plan store and the card's Launch. */
  readonly tools?: Omit<DriverToolOptions, "projection">;
  /** `split_request`: the Improve starter for the new drivers. Absent: no split tool. */
  readonly split?: Pick<SplitRequestOptions, "start">;
};

export function createDriverExtension({
  projection,
  catalog,
  tools,
  split,
}: DriverExtensionOptions): RunParticipant {
  const snapshots = createRunSnapshots<string | undefined>();
  async function render(threadId: string): Promise<string | undefined> {
    const built = projection();
    await built.ready();
    const projectId = driverProject(built, threadId);
    if (projectId === undefined) return undefined;
    const rootId = built.thread(threadId)?.doc.featureRootId;
    const root = rootId === undefined ? undefined : built.thread(rootId);
    const headLed = root !== undefined && root.doc.deletedAt === undefined && isHeadLed(root.doc);
    return renderDriverSection(await catalog(projectId), headLed ? { headId: root.id } : {});
  }
  const extension = defineExtension({
    name: DRIVER_EXTENSION,
    tools: [
      ...(tools === undefined ? [] : createDriverTools({ projection, ...tools })),
      ...(split === undefined ? [] : [createSplitRequestTool({ projection, start: split.start })]),
    ],
    sections: [
      section(DRIVER_SECTION_KEY, (input) => {
        const threadId = String(input.conversationId);
        return snapshots.get(threadId, () => render(threadId));
      }),
    ],
    hooks: [
      ...(split === undefined ? [] : [createSplitGate({ projection })]),
      hook(GenerationTask, {
        afterRun(_run, api) {
          snapshots.runEnded(String(api.conversationId));
          return undefined;
        },
      }),
    ],
  });
  return { extension, runEnded: snapshots.runEnded };
}
