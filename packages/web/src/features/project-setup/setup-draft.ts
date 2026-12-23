/** What the checks and worktree steps start with, and what they save. */
import type {
  CheckCommands,
  DetectedSetupValue,
  ProjectSetupView,
  SetupStep,
  WorktreeSetup,
} from "@pi-canopy/shared/project-setup/project-setup";

export const CHECK_FIELDS = ["test", "lint", "typecheck"] as const;
export type CheckField = (typeof CHECK_FIELDS)[number];
export type ChecksDraft = Readonly<Record<CheckField, string>>;

/** A step nobody answered yet starts with what core found; an answered one with what was saved. */
const isOpen = (view: ProjectSetupView, step: string): boolean =>
  view.steps.some((one) => one.step === step && one.status === "todo");

export function detectedValue(
  view: Pick<ProjectSetupView, "detected">,
  field: DetectedSetupValue["field"],
): DetectedSetupValue | undefined {
  return view.detected.find((one) => one.field === field);
}

export function checksDraft(view: ProjectSetupView): ChecksDraft {
  const start = (field: CheckField): string =>
    view.checks[field] ??
    (isOpen(view, "checks") ? detectedValue(view, field)?.value : undefined) ??
    "";
  return { test: start("test"), lint: start("lint"), typecheck: start("typecheck") };
}

/** What Settings starts with: only what is saved. A found command is offered below its field. */
export const savedChecks = (checks: CheckCommands): ChecksDraft => ({
  test: checks.test ?? "",
  lint: checks.lint ?? "",
  typecheck: checks.typecheck ?? "",
});

export function checksOf(draft: ChecksDraft): CheckCommands {
  return Object.fromEntries(
    CHECK_FIELDS.map((field) => [field, draft[field].trim()]).filter(([, value]) => value !== ""),
  );
}

export type WorktreeDraft = { readonly install: string; readonly copyFiles: readonly string[] };

export const detectedFiles = (view: Pick<ProjectSetupView, "detected">): string[] =>
  view.detected.filter((one) => one.field === "copyFile").map((one) => one.value);

/** {@link savedChecks} for the worktree setup. */
export const savedWorktree = ({ install, copyFiles }: WorktreeSetup): WorktreeDraft => ({
  install: install ?? "",
  copyFiles,
});

export function worktreeDraft(view: ProjectSetupView): WorktreeDraft {
  const { install, copyFiles } = view.worktree;
  if (!isOpen(view, "worktree")) return savedWorktree(view.worktree);
  return {
    install: install ?? detectedValue(view, "install")?.value ?? "",
    copyFiles: copyFiles.length > 0 ? copyFiles : detectedFiles(view),
  };
}

export function worktreeOf(draft: WorktreeDraft): WorktreeSetup {
  const install = draft.install.trim();
  return { install: install === "" ? null : install, copyFiles: [...draft.copyFiles] };
}

export function stepTitle(step: SetupStep): string {
  if (step.owner === "harness") return step.title;
  switch (step.step) {
    case "harness":
      return "Harness";
    case "checks":
      return "Checks";
    case "worktree":
      return "Worktree setup";
    default: {
      const _exhaustive: never = step;
      return _exhaustive;
    }
  }
}

/** One line on what a finished core step holds, for the summary. */
export function stepSummary(view: ProjectSetupView, step: SetupStep): string | undefined {
  if (step.owner === "harness") return undefined;
  switch (step.step) {
    case "harness":
      return view.defaultHarness ?? undefined;
    case "checks": {
      const commands = CHECK_FIELDS.map((field) => view.checks[field]).filter(
        (command) => command !== undefined,
      );
      return commands.length === 0 ? "No commands" : commands.join("; ");
    }
    case "worktree": {
      const { install, copyFiles } = view.worktree;
      const files = copyFiles.length === 0 ? undefined : `copies ${copyFiles.join(", ")}`;
      const parts = [install ?? undefined, files].filter((part) => part !== undefined);
      return parts.length === 0 ? "Nothing to run or copy" : parts.join(", ");
    }
    default: {
      const _exhaustive: never = step;
      return _exhaustive;
    }
  }
}
