import type { PlanBranchView } from "@pi-canopy/shared/api/views";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import {
  MAX_PLAN_BRANCHES,
  type PlanBranchInput,
  PlanBranchesInputSchema,
  planBranchKey,
  type PlanDependency,
} from "@pi-canopy/shared/threads/plan";

/** One branch in Edit plan (W12.2). Tags stay as typed until Save. */
export type BranchDraft = {
  readonly key: string;
  readonly title: string;
  readonly brief: string;
  readonly mode: ThreadMode;
  readonly dependsOn: readonly PlanDependency[];
  readonly tagsText: string;
};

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
  }));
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
  };
}

export function canAddBranch(drafts: readonly BranchDraft[]): boolean {
  return drafts.length < MAX_PLAN_BRANCHES;
}

/** Removes a branch, and every other branch's dependency on it. */
export function removeBranch(drafts: readonly BranchDraft[], key: string): BranchDraft[] {
  const removed: PlanDependency = { kind: "branch", key };
  return drafts
    .filter((draft) => draft.key !== key)
    .map((draft) => ({
      ...draft,
      dependsOn: draft.dependsOn.filter((dep) => !sameDependency(dep, removed)),
    }));
}

export function toInput(drafts: readonly BranchDraft[]): PlanBranchInput[] {
  return drafts.map(({ tagsText, ...branch }) => ({
    ...branch,
    dependsOn: [...branch.dependsOn],
    tags: splitTags(tagsText),
  }));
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
};

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
