import type { PlanBranchView } from "@pi-canopy/shared/contract/plans/plan-view";
import type { ThreadMode } from "@pi-canopy/shared/contract/threads/thread-fields";
import {
  overRecommendedPlanSize,
  type PlanBranchInput,
  PlanBranchesInputSchema,
  planBranchKey,
  type PlanDependency,
  RECOMMENDED_PLAN_BRANCHES,
} from "@pi-canopy/shared/contract/plans/plan";

/**
 * Branch fields Edit plan has no control for (F52). Save sends them back as they came; only
 * removing a branch changes them (`removeBranch`). A field the branch did not have stays absent.
 */
type CarriedFields = Pick<
  PlanBranchInput,
  "parent" | "skills" | "runFirst" | "extensions" | "accept" | "acceptManual" | "review"
>;

/** One branch in Edit plan (W12.2). Tags stay as typed until Save. */
export type BranchDraft = {
  readonly key: string;
  readonly title: string;
  readonly brief: string;
  readonly mode: ThreadMode;
  readonly dependsOn: readonly PlanDependency[];
  readonly tagsText: string;
  /** Build nodes' owned paths (thread-structure FR-P2), one per line or comma-separated. */
  readonly ownsText: string;
  readonly carried: CarriedFields;
};

function carriedFields(branch: PlanBranchView): CarriedFields {
  const { parent, skills, runFirst, extensions, accept, acceptManual, review } = branch;
  return {
    ...(parent === undefined ? {} : { parent }),
    ...(skills === undefined ? {} : { skills }),
    ...(runFirst === undefined ? {} : { runFirst }),
    ...(extensions === undefined ? {} : { extensions }),
    ...(accept === undefined ? {} : { accept }),
    ...(acceptManual === undefined ? {} : { acceptManual }),
    ...(review === undefined ? {} : { review }),
  };
}

export function draftFromBranches(branches: readonly PlanBranchView[]): BranchDraft[] {
  return branches.map((branch) => ({
    key: branch.key,
    title: branch.title,
    brief: branch.brief,
    mode: branch.mode,
    dependsOn: branch.dependsOn.map((dep) =>
      dep.kind === "branch"
        ? { kind: "branch", key: dep.key }
        : { kind: "thread", threadId: dep.threadId },
    ),
    tagsText: branch.tags.join(", "),
    ownsText: (branch.owns ?? []).join("\n"),
    carried: carriedFields(branch),
  }));
}

/** "a/b, c\nd" → ["a/b", "c", "d"]; commas and line breaks separate owned paths. */
export function splitOwns(text: string): string[] {
  return text
    .split(/[\n,]+/)
    .map((path) => path.trim())
    .filter((path) => path.length > 0);
}

/** "a, b c" → ["a", "b", "c"]; commas and spaces both separate tags. */
export function splitTags(text: string): string[] {
  return text.split(/[\s,]+/).filter((tag) => tag.length > 0);
}

export function sameDependency(a: PlanDependency, b: PlanDependency): boolean {
  if (a.kind === "branch") return b.kind === "branch" && a.key === b.key;
  return b.kind === "thread" && a.threadId === b.threadId;
}

/** Adds `dep` to the branch, or removes it when `on` is false. */
export function toggleDependency(
  branch: BranchDraft,
  dep: PlanDependency,
  on: boolean,
): BranchDraft {
  const rest = branch.dependsOn.filter((other) => !sameDependency(other, dep));
  return { ...branch, dependsOn: on ? [...rest, dep] : rest };
}

/** A new empty branch with the first unused `b<n>` key. */
export function newBranch(drafts: readonly BranchDraft[]): BranchDraft {
  const used = new Set(drafts.map((draft) => draft.key));
  let index = drafts.length;
  while (used.has(planBranchKey(index))) index++;
  return {
    key: planBranchKey(index),
    title: "",
    brief: "",
    mode: "discuss",
    dependsOn: [],
    tagsText: "",
    ownsText: "",
    carried: {},
  };
}

/**
 * The note a plan of `count` branches shows when it is bigger than we recommend, or undefined.
 * It never blocks: the plan still saves and launches.
 */
export function planSizeNote(count: number): string | undefined {
  if (!overRecommendedPlanSize(count)) return undefined;
  return (
    `${count} nodes is more than the ${RECOMMENDED_PLAN_BRANCHES} we recommend for one plan. ` +
    "A big tree is harder to review and costs more, but you can still launch it."
  );
}

/**
 * Removes a branch, and every other branch's dependency on it. A branch whose parent was the
 * removed one moves under the removed branch's parent (HEAD when it had none), which is earlier in
 * the plan, so the parent check still passes.
 */
export function removeBranch(drafts: readonly BranchDraft[], key: string): BranchDraft[] {
  const removed: PlanDependency = { kind: "branch", key };
  const parentOfRemoved = drafts.find((draft) => draft.key === key)?.carried.parent ?? {
    kind: "head",
  };
  return drafts
    .filter((draft) => draft.key !== key)
    .map((draft) => {
      const { parent } = draft.carried;
      const orphaned = parent?.kind === "branch" && parent.key === key;
      return {
        ...draft,
        dependsOn: draft.dependsOn.filter((dep) => !sameDependency(dep, removed)),
        carried: orphaned ? { ...draft.carried, parent: parentOfRemoved } : draft.carried,
      };
    });
}

export function toInput(drafts: readonly BranchDraft[]): PlanBranchInput[] {
  return drafts.map(({ tagsText, ownsText, carried, ...branch }) => {
    const owns = splitOwns(ownsText);
    return {
      ...branch,
      ...carried,
      dependsOn: [...branch.dependsOn],
      tags: splitTags(tagsText),
      // A discuss node owns nothing; its typed paths are kept in the draft, not sent.
      ...(branch.mode === "build" && owns.length > 0 ? { owns } : {}),
    };
  });
}

/** Unsaved changes: the draft differs from the plan's branches. */
export function isDirty(
  drafts: readonly BranchDraft[],
  branches: readonly PlanBranchView[],
): boolean {
  return JSON.stringify(drafts) !== JSON.stringify(draftFromBranches(branches));
}

export type DraftCheck =
  | { readonly ok: true; readonly branches: PlanBranchInput[] }
  | { readonly ok: false; readonly errors: readonly string[] };

/**
 * Checks the draft with `PlanBranchesInputSchema` before Save. Each error names its branch by
 * position ("Branch 2: …"), or reads as a plan-wide message.
 */
export function checkDraft(drafts: readonly BranchDraft[]): DraftCheck {
  const branches = toInput(drafts);
  const parsed = PlanBranchesInputSchema.safeParse(branches);
  if (parsed.success) return { ok: true, branches };
  const errors = parsed.error.issues.map((issue) => {
    const [index, field] = issue.path;
    if (typeof index !== "number") return capitalize(issue.message);
    const where = typeof field === "string" ? ` ${FIELD_NAMES[field] ?? field}` : "";
    return `Branch ${index + 1}${where}: ${issue.message}`;
  });
  return { ok: false, errors: [...new Set(errors)] };
}

const FIELD_NAMES: Record<string, string> = {
  title: "title",
  brief: "brief",
  mode: "mode",
  dependsOn: "dependencies",
  tags: "tags",
  key: "key",
  parent: "parent",
  skills: "skills",
  runFirst: "run-first skills",
  extensions: "extensions",
  owns: "owned paths",
};

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
