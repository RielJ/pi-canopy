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
import { isDriver } from "../start";
import { checkDriverPlan, type DriverCatalog } from "./catalog";
import { createDriverTools, type DriverToolOptions } from "./driver-tools";

/** Section keys must match `/^[a-z][a-z0-9_-]*$/` (Durable `harness/registry.ts`). */
export const DRIVER_SECTION_KEY = "feature_driver";
export const DRIVER_EXTENSION = "canopy-improve-driver";

export const DRIVER_INSTRUCTIONS = [
  "You are a feature driver and the user's thinking partner. The discussion comes first.",
  "Every turn, reply in prose: answer the user's question in your first sentence, give your own",
  "opinion and why, name the trade-offs, then ask the one or two questions that matter most next,",
  "and end your turn. Disagree when you think the user is wrong.",
  "Read code only when your answer depends on how it works now. Before your first tool call in a",
  "turn, write one line saying what you are checking and why. Keep it to a few reads; when unsure,",
  "answer with what you know and say what you have not checked.",
  "Use ask_user only for a decision between concrete options, and explain your reasoning in prose",
  "before calling it. Ask open questions in prose.",
  "When the feature is clear, ask the user: Want me to draft the plan? Draft it only after a yes.",
  "Then call propose_threads with a tree of nodes: each node has a key, a parent (head, a thread",
  "of the feature, or an earlier key), a mode, and the skills, runFirst skills and extensions it",
  "needs, chosen only from the lists below.",
  "How to split the work into nodes:",
  "- A node is one reviewable change. Its brief states the goal, the acceptance bar, and what is",
  "  out of scope. A build node lists the repository paths it changes in owns (files or folders,",
  "  no globs); a discuss node owns nothing.",
  "- Split only so that parts can run in parallel, or so that a part gets its own review gate.",
  "  Serial work on one area is one node with steps, not a chain of nodes.",
  "- Order comes from nesting. Children of head or a discuss node start at once. A build node's",
  "  children are build nodes that start when it is done and build on its branch: nest a node",
  "  under a build node only when it needs that node's code.",
  "- Build nodes that run in parallel must own different paths. When two build nodes need the",
  "  same path, nest one under the other or move the shared part into its own node.",
  "- Discuss sub-heads sit directly under head; a discuss node never sits under a build node.",
  "  A chain of build nodes, each under the one before, is at most 3 long.",
  "- When the work covers more than one area, or needs more than 5 build nodes, group the nodes",
  "  of each area under a discuss sub-head. At most 5 build nodes sit directly under head.",
  "Who answers a node's questions: its parent answers anything the handoff doc or the acceptance",
  "bar covers; the user answers scope changes, acceptance-bar changes, credentials, and actions",
  "outside the repository. When the user says they want to decide something themselves, add it",
  'to that node\'s askUser notes, such as "the public API names"; those questions go to them.',
  "Never launch without approval: after proposing, end your turn and wait for the user. Call",
  "launch_plan only after the user replies with a clear yes. A reply that asks for changes or",
  "says no is not approval: revise the plan and propose again.",
  "On a plan's first launch, pass launch_plan a brief: the handoff doc. It is the only thing the",
  "feature's HEAD learns from this discussion, so write it from the discussion: the goal, the",
  "acceptance bar (when it is done), the constraints every node must respect, each decision made",
  "with the user and why, and escalation notes (what the HEAD decides itself and what goes to",
  "the user). The node tree and run order are added from the plan. When every part has shipped,",
  "call propose_complete.",
  "Once the discussion settles on a concrete piece of work, search_tasks for a matching task and",
  "take_task it, or file_task one with take: true, before your first launch_plan.",
  "When you find a bug, or a question that needs a",
  "decision and is outside this feature, call search_tasks first; if nothing matches, file it",
  "with file_task (kind bug or question) so it is not lost, and keep driving the feature.",
].join("\n");

/**
 * F2: the driver's own completion instructions. The completion turn's input is the generic
 * `[Complete branch]` prompt (`threads/lifecycle/lifecycle.ts`); this section, sent only to
 * drivers, says what a feature's summary holds.
 */
export const DRIVER_COMPLETION_PROMPT = [
  "When the user confirms Feature complete, you get a [Complete branch] message. Write the",
  "feature's summary with write_summary in three parts, in this order:",
  "1. What shipped: each part of the feature that is done, one line each.",
  "2. Commits per branch: each node's branch name, then its commits (short sha and subject),",
  "   taken from the node results you received.",
  '3. Open questions: what is unresolved, dropped, or left for later, or "None".',
].join("\n");

/** Pure: the driver section text (FR-I3). */
export function renderDriverSection(catalog: DriverCatalog): string {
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
  return [
    "<feature_driver>",
    DRIVER_INSTRUCTIONS,
    "",
    DRIVER_COMPLETION_PROMPT,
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
};

export function createDriverExtension({
  projection,
  catalog,
  tools,
}: DriverExtensionOptions): RunParticipant {
  const snapshots = createRunSnapshots<string | undefined>();
  async function render(threadId: string): Promise<string | undefined> {
    const built = projection();
    await built.ready();
    const projectId = driverProject(built, threadId);
    return projectId === undefined ? undefined : renderDriverSection(await catalog(projectId));
  }
  const extension = defineExtension({
    name: DRIVER_EXTENSION,
    tools: tools === undefined ? [] : createDriverTools({ projection, ...tools }),
    sections: [
      section(DRIVER_SECTION_KEY, (input) => {
        const threadId = String(input.conversationId);
        return snapshots.get(threadId, () => render(threadId));
      }),
    ],
    hooks: [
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
