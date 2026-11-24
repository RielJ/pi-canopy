import type { PlanBranchView } from "@pi-canopy/shared/api/views";
import type { ThreadMode } from "@pi-canopy/shared/threads/thread-fields";
import {
  MAX_PLAN_BRANCHES,
  type PlanBranchInput,
  PlanBranchesInputSchema,
  planBranchKey,
  type PlanDependency,
} from "@pi-canopy/shared/threads/plan";

/**
 * Branch fields Edit plan has no control for (F52). Save sends them back as they came; only
 * removing a branch changes them (`removeBranch`). A field the branch did not have stays absent.
 */
type CarriedFields = Pick<PlanBranchInput, "parent" | "skills" | "runFirst" | "extensions">;

/** One branch in Edit plan (W12.2). Tags stay as typed until Save. */
export type BranchDraft = {
  readonly key: string;
  readonly title: string;
  readonly brief: string;
  readonly mode: ThreadMode;
  readonly dependsOn: readonly PlanDependency[];
  readonly tagsText: string;
  readonly carried: CarriedFields;
};

function carriedFields({ parent, skills, runFirst, extensions }: PlanBranchView): CarriedFields {
  return {
    ...(parent === undefined ? {} : { parent }),
    ...(skills === undefined ? {} : { skills }),
    ...(runFirst === undefined ? {} : { runFirst }),
    ...(extensions === undefined ? {} : { extensions }),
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
    carried: carriedFields(branch),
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
    carried: {},
  };
}

export function canAddBranch(drafts: readonly BranchDraft[]): boolean {
  return drafts.length < MAX_PLAN_BRANCHES;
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
  return drafts.map(({ tagsText, carried, ...branch }) => ({
    ...branch,
    ...carried,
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
  parent: "parent",
  skills: "skills",
  runFirst: "run-first skills",
  extensions: "extensions",
};

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}
