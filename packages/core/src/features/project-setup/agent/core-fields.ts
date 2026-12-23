/** What the setup agent may propose on core's own steps, and how an accepted one is applied. */
import {
  type CheckCommands,
  type ProjectSetupView,
  type SetupProposal,
  type WorktreeSetup,
  WorktreeSetupSchema,
} from "@pi-canopy/shared/project-setup/project-setup";
import { z } from "zod";
import type { HarnessSetupGuide } from "@/features/harness/port/capabilities";
import { err, ok } from "@/features/harness/port/result";

const CommandFieldSchema = z.enum(["test", "lint", "typecheck"]);
const FileSchema = WorktreeSetupSchema.shape.copyFiles.element;

const TITLE = {
  test: "Test",
  lint: "Lint",
  typecheck: "Typecheck",
  install: "Install command",
  copyFile: "File to copy",
} as const;

export const CORE_FIELDS_TEXT = `Step checks has the fields "test", "lint" and "typecheck": the command that does it for the whole project.
Step worktree has the fields "install", the command that makes a fresh checkout ready, and "copyFile", the repo-relative path of a file git ignores that a fresh checkout needs, such as .env.local.`;

/** The value a field shows: what is saved, or what core found while its step is open. */
export function shownValue(
  view: Pick<ProjectSetupView, "steps" | "checks" | "worktree" | "detected">,
  field: keyof typeof TITLE,
): string {
  if (field === "copyFile") return "";
  const step = field === "install" ? "worktree" : "checks";
  const saved = field === "install" ? view.worktree.install : view.checks[field];
  const isOpen = view.steps.some((one) => one.step === step && one.status === "todo");
  const found = isOpen ? view.detected.find((one) => one.field === field)?.value : undefined;
  return saved ?? found ?? "";
}

/** {@link HarnessSetupGuide.check} for core's steps. */
export function checkCoreChange(
  view: ProjectSetupView,
  { step, field, to }: Parameters<HarnessSetupGuide["check"]>[0],
): ReturnType<HarnessSetupGuide["check"]> {
  if (step === "checks") {
    const command = CommandFieldSchema.safeParse(field);
    if (!command.success) return err('Step checks has the fields "test", "lint" and "typecheck".');
    const from = shownValue(view, command.data);
    return ok({ title: TITLE[command.data], from, isList: false });
  }
  if (step === "worktree" && field === "install") {
    return ok({ title: TITLE.install, from: shownValue(view, "install"), isList: false });
  }
  if (step === "worktree" && field === "copyFile") {
    if (!FileSchema.safeParse(to).success) return err(`${to} is not a path inside the repo.`);
    return view.worktree.copyFiles.includes(to)
      ? err(`${to} is on the list already.`)
      : ok({ title: TITLE.copyFile, from: "", isList: true });
  }
  return err(
    step === "worktree"
      ? 'Step worktree has the fields "install" and "copyFile".'
      : `You cannot propose changes on ${step}.`,
  );
}

export type CoreValues = { readonly checks: CheckCommands; readonly worktree: WorktreeSetup };

/** `values` with an accepted proposal in. One of a harness step changes nothing here. */
export function applyProposal(
  values: CoreValues,
  { step, field, to }: Pick<SetupProposal, "step" | "field" | "to">,
): CoreValues {
  const { checks, worktree } = values;
  if (step === "checks") {
    return { ...values, checks: { ...checks, [CommandFieldSchema.parse(field)]: to } };
  }
  if (step !== "worktree") return values;
  if (field === "install") return { ...values, worktree: { ...worktree, install: to } };
  const copyFiles = [...worktree.copyFiles.filter((file) => file !== to), to];
  return { ...values, worktree: { ...worktree, copyFiles } };
}
