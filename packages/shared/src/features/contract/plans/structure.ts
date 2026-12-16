/**
 * Plan structure rules (thread-structure spec §4.1, §4.2): who may be a parent, how deep a plan
 * goes, how many Build nodes sit directly under the HEAD, and which paths each Build node owns.
 * Order comes from nesting (FR-P1): a Discuss node's children start at once, a Build node's
 * children start when it is Done. Pure. The shared plan schemas run them on every new or edited
 * plan (`NewPlanBranchesSchema`, `PlanBranchesInputSchema`); stored plans parse without them, so
 * plans written before these rules still load. The server adds what only it knows: a `thread`
 * parent's mode, depth and Build chain.
 */

/** FR-S2: Discuss nodes sit directly under the HEAD (HEAD → sub-head), never deeper. */
export const MAX_DISCUSS_DEPTH = 1;

/** FR-S2: longest chain of Build nodes, each the child of the one before. */
export const MAX_BUILD_CHAIN = 3;

/** FR-S1: most Build nodes directly under the HEAD before the plan must group them. */
export const MAX_BUILD_NODES_UNDER_HEAD = 5;

/**
 * Tree workflow K3: most children of one node in a plan. The HEAD keeps its own rule
 * (`MAX_BUILD_NODES_UNDER_HEAD`), because grouping is how a plan gets under it.
 */
export const MAX_CHILDREN = 4;

/** K3: a Discuss sub-head with children groups at least this many nodes. */
export const MIN_SUB_HEAD_CHILDREN = 2;

/** The parts of a plan branch the structure rules read. */
export type StructureBranch = {
  readonly key: string;
  /** Names the node in errors; the key when absent. */
  readonly title?: string | undefined;
  readonly mode: "discuss" | "build";
  readonly parent?:
    | { readonly kind: "head" }
    | { readonly kind: "thread"; readonly threadId: string }
    | { readonly kind: "branch"; readonly key: string }
    | undefined;
  readonly dependsOn: readonly (
    | { readonly kind: "branch"; readonly key: string }
    | { readonly kind: "thread"; readonly threadId: string }
  )[];
  readonly owns?: readonly string[] | undefined;
  /** K3. Absent on plans stored before it. */
  readonly accept?: readonly string[] | undefined;
  readonly acceptManual?: readonly unknown[] | undefined;
  readonly review?: boolean | undefined;
};

/** A live thread a branch names as its parent, as the server sees it. */
export type StructureThread = {
  /** True for the feature root's HEAD: it may parent any node. */
  readonly head: boolean;
  readonly mode: "discuss" | "build";
  /** Distance from the HEAD (the HEAD is 0). */
  readonly depth: number;
  /** Build nodes in a row ending at this thread, itself included; 0 for a Discuss thread. */
  readonly buildChain: number;
  /** Names the thread in errors. */
  readonly title: string;
};

/** How a parent stands for the rules: its mode, depth and Build chain. */
export type ParentStanding = {
  readonly mode: "discuss" | "build";
  readonly head: boolean;
  readonly depth: number;
  readonly buildChain: number;
  /** Names the parent in errors: `build node "API"`, `discuss thread "Area"`, `the HEAD`. */
  readonly label: string;
  /** A discuss node of this plan under a build node: it waits for that build (FR-P1). */
  readonly waits?: boolean;
};

/**
 * Whether a broken rule stops the plan. An `error` plan cannot launch as written, so the model
 * gets it back. A `warning` breaks a policy the tree still builds without: the plan is written,
 * and its card asks the user to launch anyway or replan (`planWarnings`).
 */
export type IssueSeverity = "error" | "warning";

/** One broken rule. `path` starts at the branch index, as zod issue paths do. */
export type StructureIssue = {
  readonly path: (string | number)[];
  readonly message: string;
  readonly severity: IssueSeverity;
};
