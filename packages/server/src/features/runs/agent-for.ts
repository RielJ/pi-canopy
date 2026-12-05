/**
 * One place decides which extensions and deferred tools a node's agent selects (tree-roles FR-T1 to
 * FR-T4). `agentFor` maps a role, the run kind and the deferred tools on offer to the stored agent
 * state; `applyAgentFor` writes it in the caller's commit. Every commit that creates a node,
 * changes its role, starts or ends a build, or offers or retracts a deferred tool goes through
 * here, so no write drops another one's choice (I24, I25).
 *
 * Names, not objects: Pi Durable stores `AgentState.extensions` and `modelTools` as names and
 * `configure` reads only `.name`, so this module writes `AgentDoc` directly and stays a leaf that
 * every feature can import without a cycle.
 */
import {
  AgentDoc,
  type AgentState,
  type ConversationId,
  type Tx,
} from "@earendil-works/pi-durable";
import type { AgentRole, ThreadRole } from "@pi-canopy/shared/threads/thread-role";

/** The Discuss tools (`read`, `ls`, `grep`, `run`, …). In the host default selection. */
export const CANOPY_EXTENSION = "canopy";
/** The Build tools. Optional: selected only for a build run. */
export const BUILD_EXTENSION = "canopy-build";
/** Tree edits, `reopen_child`, and the deferred `roll_up`. HEADs and sub-heads. */
export const TREE_LEAD_EXTENSION = "canopy-tree-lead";
/** `mark_feature_done`, `merge_feature`, `cleanup_feature`. The feature HEAD. */
export const FEATURE_HEAD_EXTENSION = "canopy-feature-merge";
/**
 * `propose_threads`, `suggest_tags`. Every role except a `feature_build` leaf: a leaf reports to
 * its parent with `send` or `ask` and does not plan or tag (`agentFor` removes it).
 */
export const THREAD_PLANNING_EXTENSION = "canopy-thread-planning";
/** `launch_plan`, `propose_complete`. The Improve driver. */
export const DRIVER_EXTENSION = "canopy-improve-driver";

/** `tree_sync`. Optional: added to a `feature_build` node's build run (FR-T2, I12). */
export const FEATURE_BUILD_EXTENSION = "canopy-feature-build";

/** `write`, `edit`, `bash` in a Discuss run (FR-DE1). Optional: added for roles with `edits`. */
export const DISCUSS_EDIT_EXTENSION = "canopy-discuss-edit";

/** The deferred tools a lifecycle step offers for one turn (FR-T4). */
export const DEFERRED_ROLE_TOOLS = ["write_summary", "roll_up"] as const;
export type DeferredRoleTool = (typeof DEFERRED_ROLE_TOOLS)[number];

/** What the agent runs as: Discuss tools, or Build tools in the node's worktree. */
export type AgentRun = "discuss" | "build";

/** The role extensions, besides the host default selection (FR-T2). */
const ROLE_EXTENSIONS = {
  improve_head: [],
  driver: [DRIVER_EXTENSION],
  feature_head: [TREE_LEAD_EXTENSION, FEATURE_HEAD_EXTENSION],
  plain_root: [],
  sub_head: [TREE_LEAD_EXTENSION],
  helper: [],
  feature_build: [],
  plain_discuss: [],
  plain_build: [],
} as const satisfies Record<ThreadRole, readonly string[]>;

/**
 * The role extensions. They stay in the host default selection, where they were installed, so
 * their prompt sections keep their place before `canopy_context` (prompt cache); `agentFor`
 * removes the ones a role does not get. A row never synced falls back to all of them, each tool
 * still behind its gate.
 */
export const ROLE_EXTENSION_NAMES: readonly string[] = [
  TREE_LEAD_EXTENSION,
  FEATURE_HEAD_EXTENSION,
  DRIVER_EXTENSION,
];

export type RoleAgent = {
  readonly extensions: { readonly add: readonly string[]; readonly remove: readonly string[] };
  readonly deferred: readonly DeferredRoleTool[];
};

/**
 * The complete extension selection for `role` in a `run`, as an edit of the host default
 * selection: the role extensions the role does not get are removed, and a build run adds the
 * Build tools (optional, appended) and removes the Discuss tools. `deferred` keeps only the tools the role's extensions provide (`roll_up` needs
 * `tree-lead`).
 */
export function agentFor(input: {
  readonly role: ThreadRole;
  /** FR-DE1: a Discuss run adds `discuss-edit`. Build runs have their own write tools. */
  readonly edits: boolean;
  readonly run: AgentRun;
  readonly deferred?: readonly DeferredRoleTool[];
}): RoleAgent {
  const roleExtensions: readonly string[] = ROLE_EXTENSIONS[input.role];
  const add =
    input.run === "build"
      ? [BUILD_EXTENSION, ...(input.role === "feature_build" ? [FEATURE_BUILD_EXTENSION] : [])]
      : input.edits
        ? [DISCUSS_EDIT_EXTENSION]
        : [];
  const remove = [
    ...(input.run === "build" ? [CANOPY_EXTENSION] : []),
    ...ROLE_EXTENSION_NAMES.filter((name) => !roleExtensions.includes(name)),
    ...(input.role === "feature_build" ? [THREAD_PLANNING_EXTENSION] : []),
  ];
  const deferred = (input.deferred ?? []).filter(
    (tool) => tool !== "roll_up" || roleExtensions.includes(TREE_LEAD_EXTENSION),
  );
  return { extensions: { add, remove }, deferred: [...new Set(deferred)] };
}

/** The run kind the stored state selects: a build run once `canopy-build` is added. */
export function storedRun(state: AgentState): AgentRun {
  const extensions = state.extensions;
  if (extensions === undefined) return "discuss";
  const selected = Array.isArray(extensions) ? extensions : (extensions.add ?? []);
  return selected.includes(BUILD_EXTENSION) ? "build" : "discuss";
}

function storedDeferred(state: AgentState): DeferredRoleTool[] {
  const modelTools = state.modelTools;
  const added = modelTools === undefined || Array.isArray(modelTools) ? [] : (modelTools.add ?? []);
  return DEFERRED_ROLE_TOOLS.filter((tool) => added.includes(tool));
}

/**
 * Write `agentFor` for `role` into the conversation's agent, in the caller's commit. `run` and the
 * deferred tools default to what is stored, so a step that only offers `roll_up` keeps a running
 * build's tools. Other `modelTools` names (tools `tool_search` loaded) are kept.
 */
export async function applyAgentFor(
  tx: Tx,
  conversationId: ConversationId,
  input: AgentRole & {
    readonly run?: AgentRun;
    readonly offer?: readonly DeferredRoleTool[];
    readonly retract?: readonly DeferredRoleTool[] | "all";
  },
): Promise<RoleAgent> {
  const state = await tx.doc(AgentDoc, conversationId);
  const retracted = input.retract === "all" ? DEFERRED_ROLE_TOOLS : (input.retract ?? []);
  const deferred = [...storedDeferred(state), ...(input.offer ?? [])].filter(
    (tool) => !retracted.includes(tool),
  );
  const agent = agentFor({
    role: input.role,
    edits: input.edits,
    run: input.run ?? storedRun(state),
    deferred,
  });
  state.extensions = {
    ...(agent.extensions.add.length === 0 ? {} : { add: [...agent.extensions.add] }),
    ...(agent.extensions.remove.length === 0 ? {} : { remove: [...agent.extensions.remove] }),
  };
  const modelTools = state.modelTools;
  if (Array.isArray(modelTools)) {
    // An exact list (a hidden writer fork) is not a role node's; leave it.
    return agent;
  }
  const others = (modelTools?.add ?? []).filter(
    (name) => !(DEFERRED_ROLE_TOOLS as readonly string[]).includes(name),
  );
  const add = [...others, ...agent.deferred];
  const remove = modelTools?.remove;
  if (add.length === 0 && (remove === undefined || remove.length === 0)) delete state.modelTools;
  else
    state.modelTools = {
      ...(remove === undefined || remove.length === 0 ? {} : { remove }),
      ...(add.length === 0 ? {} : { add }),
    };
  return agent;
}

/**
 * `modelTools` with its dispatcher entries in `remove` replaced by `hidden`; other names (role
 * filters, Pi Durable's own) are kept. `undefined` when nothing changes. An exact list (a hidden
 * writer fork) is left alone: it already names every tool it offers.
 */
export function withHiddenTools(
  modelTools: AgentState["modelTools"],
  input: { readonly dispatcherTools: ReadonlySet<string>; readonly hidden: readonly string[] },
): { readonly next: AgentState["modelTools"] } | undefined {
  if (Array.isArray(modelTools)) return undefined;
  const current = modelTools?.remove ?? [];
  const others = current.filter((name) => !input.dispatcherTools.has(name));
  const remove = [...others, ...input.hidden];
  const same = remove.length === current.length && remove.every((name, i) => name === current[i]);
  if (same) return undefined;
  const add = modelTools?.add ?? [];
  if (remove.length === 0 && add.length === 0) return { next: undefined };
  return {
    next: {
      ...(remove.length === 0 ? {} : { remove }),
      ...(add.length === 0 ? {} : { add: [...add] }),
    },
  };
}

/**
 * FR-T5 (I23): store the pi-extension tools a thread did not enable in its `modelTools.remove`.
 * `applyAgentFor` keeps `remove` as it is, so the two writers never erase each other.
 */
export async function applyHiddenTools(
  tx: Tx,
  conversationId: ConversationId,
  input: { readonly dispatcherTools: ReadonlySet<string>; readonly hidden: readonly string[] },
): Promise<void> {
  const state = await tx.doc(AgentDoc, conversationId);
  const change = withHiddenTools(state.modelTools, input);
  if (change === undefined) return;
  if (change.next === undefined) delete state.modelTools;
  else state.modelTools = change.next;
}
