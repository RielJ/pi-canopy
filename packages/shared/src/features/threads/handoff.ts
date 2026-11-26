/**
 * Thread-structure FR-H1: the handoff doc a driver passes `launch_plan` on a plan's first launch.
 * It becomes the first entry of the feature root's HEAD and is the only thing the HEAD gets from
 * the driver (FR-H2).
 *
 * The driver writes five of the seven parts. The other two, the node tree and the run order, come
 * from the plan, so they always match what was launched.
 */
import { z } from "zod";
import { type PlanBranch, planBranchParent } from "./plan";

/** The parts in FR-H1 order, with the names the error messages and headings use. */
export const HANDOFF_PARTS = {
  goal: "Goal",
  acceptanceBar: "Acceptance bar",
  constraints: "Constraints",
  decisions: "Decisions",
  nodeTree: "Node tree",
  runOrder: "Run order",
  escalation: "Escalation notes",
} as const;

function part(name: string, description: string) {
  return z
    .string({
      error: (issue) =>
        issue.input === undefined ? `The handoff doc is missing its ${name} part.` : undefined,
    })
    .trim()
    .min(1, `The handoff doc's ${name} part is empty.`)
    .describe(description);
}

const DecisionSchema = z.strictObject({
  decision: z.string().trim().min(1).describe("What was decided."),
  reason: z.string().trim().min(1).describe("Why."),
});

export const HandoffDocSchema = z.strictObject({
  title: z
    .string()
    .trim()
    .min(1)
    .describe("The feature's name, a few words. It also names the feature branch."),
  goal: part(HANDOFF_PARTS.goal, "Markdown: what the feature is for and what it changes."),
  acceptanceBar: part(
    HANDOFF_PARTS.acceptanceBar,
    "Markdown: when the feature is done, as checks someone can run or see.",
  ),
  constraints: part(
    HANDOFF_PARTS.constraints,
    'Markdown: what every node must respect. Write "None." when there are none.',
  ),
  decisions: z
    .array(DecisionSchema, {
      error: (issue) =>
        issue.input === undefined
          ? `The handoff doc is missing its ${HANDOFF_PARTS.decisions} part.`
          : undefined,
    })
    .describe("Each decision made with the user, with its reason. [] when there were none."),
  escalation: part(
    HANDOFF_PARTS.escalation,
    "Markdown: which questions the feature's HEAD answers itself and which go to the user.",
  ),
});
export type HandoffDoc = z.infer<typeof HandoffDocSchema>;

/** What the feature root keeps of the doc for its nodes' context (FR-H3). */
export type HandoffBar = { readonly goal: string; readonly acceptanceBar: string };

type TreeBranch = Pick<
  PlanBranch,
  "key" | "title" | "mode" | "brief" | "dependsOn" | "parent" | "owns"
>;

function firstLine(text: string): string {
  return text.split("\n", 1)[0] ?? "";
}

/** Each branch's depth-first position under the HEAD; plan order breaks ties. */
function treeOrder(branches: readonly TreeBranch[]): { branch: TreeBranch; depth: number }[] {
  const keys = new Set(branches.map((branch) => branch.key));
  const children = new Map<string | null, TreeBranch[]>();
  for (const branch of branches) {
    const parent = planBranchParent(branch);
    // A thread parent is outside the plan; the node shows at the top of the tree.
    const at = parent.kind === "branch" && keys.has(parent.key) ? parent.key : null;
    children.set(at, [...(children.get(at) ?? []), branch]);
  }
  const out: { branch: TreeBranch; depth: number }[] = [];
  const seen = new Set<string>();
  const walk = (at: string | null, depth: number): void => {
    for (const branch of children.get(at) ?? []) {
      if (seen.has(branch.key)) continue;
      seen.add(branch.key);
      out.push({ branch, depth });
      walk(branch.key, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

function nodeTreeLines(branches: readonly TreeBranch[]): string[] {
  const titles = new Map(branches.map((branch) => [branch.key, branch.title]));
  return treeOrder(branches).map(({ branch, depth }) => {
    const facts: string[] = [branch.mode];
    if (branch.owns !== undefined && branch.owns.length > 0) {
      facts.push(`owns ${branch.owns.join(", ")}`);
    }
    const blockers = branch.dependsOn.map((dep) =>
      dep.kind === "branch" ? (titles.get(dep.key) ?? dep.key) : `thread ${dep.threadId}`,
    );
    if (blockers.length > 0) facts.push(`depends on ${blockers.join(", ")}`);
    const indent = "  ".repeat(depth);
    return `${indent}- **${branch.title}** (${facts.join("; ")}): ${firstLine(branch.brief)}`;
  });
}

/**
 * The run order: each step lists the nodes that can start once the steps before it are done. A
 * node waits for its `dependsOn` branches and for a Build parent (FR-P1).
 */
function runOrderLines(branches: readonly TreeBranch[]): string[] {
  const byKey = new Map(branches.map((branch) => [branch.key, branch]));
  const steps = new Map<string, number>();
  const step = (branch: TreeBranch, visiting: Set<string>): number => {
    const known = steps.get(branch.key);
    if (known !== undefined) return known;
    if (visiting.has(branch.key)) return 1;
    visiting.add(branch.key);
    const waits: string[] = branch.dependsOn.flatMap((dep) =>
      dep.kind === "branch" ? [dep.key] : [],
    );
    const parent = planBranchParent(branch);
    if (parent.kind === "branch" && byKey.get(parent.key)?.mode === "build") waits.push(parent.key);
    let at = 1;
    for (const key of waits) {
      const blocker = byKey.get(key);
      if (blocker !== undefined) at = Math.max(at, step(blocker, visiting) + 1);
    }
    steps.set(branch.key, at);
    return at;
  };
  for (const branch of branches) step(branch, new Set());
  const grouped = new Map<number, string[]>();
  for (const branch of branches) {
    const at = steps.get(branch.key) ?? 1;
    grouped.set(at, [...(grouped.get(at) ?? []), branch.title]);
  }
  return [...grouped.keys()]
    .toSorted((a, b) => a - b)
    .map((at, index) => `${index + 1}. ${(grouped.get(at) ?? []).join(", ")}`);
}

/** The HEAD's first entry: the seven FR-H1 parts as Markdown, in order. */
export function renderHandoff(input: {
  readonly handoff: HandoffDoc;
  readonly branches: readonly TreeBranch[];
}): string {
  const { handoff, branches } = input;
  const decisions =
    handoff.decisions.length === 0
      ? ["None."]
      : handoff.decisions.map(({ decision, reason }) => `- ${decision} Reason: ${reason}`);
  const section = (heading: string, body: readonly string[]): string[] => [
    `## ${heading}`,
    "",
    ...body,
    "",
  ];
  return [
    `# ${handoff.title}`,
    "",
    ...section(HANDOFF_PARTS.goal, [handoff.goal]),
    ...section(HANDOFF_PARTS.acceptanceBar, [handoff.acceptanceBar]),
    ...section(HANDOFF_PARTS.constraints, [handoff.constraints]),
    ...section(HANDOFF_PARTS.decisions, decisions),
    ...section(HANDOFF_PARTS.nodeTree, nodeTreeLines(branches)),
    ...section(HANDOFF_PARTS.runOrder, runOrderLines(branches)),
    ...section(HANDOFF_PARTS.escalation, [handoff.escalation]),
  ]
    .join("\n")
    .trimEnd();
}
