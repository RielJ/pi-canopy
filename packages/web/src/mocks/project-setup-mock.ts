/** The setup routes over the mock's project settings, as `core/src/features/project-setup` serves them. */
import type {
  DetectedSetupValue,
  ProjectSetupView,
  SetupPhase,
  SetupStep,
  SetupStepStatus,
} from "@pi-canopy/shared/project-setup/project-setup";
import type { ProjectSettingsView } from "@pi-canopy/shared/settings/project-settings";
import type { AnyHandler } from "msw";
import { mockContractRoute, mockError } from "./mock-route";
import type { SettingsMockState } from "./settings-mock";

export interface MockSetup {
  phase: SetupPhase;
  steps: Record<string, SetupStepStatus>;
}

const DETECTED: DetectedSetupValue[] = [
  { field: "test", value: "just test", source: "justfile:3" },
  { field: "lint", value: "bun run lint", source: "package.json:9" },
  { field: "install", value: "bun install --frozen-lockfile", source: "bun.lock" },
  { field: "copyFile", value: "packages/web/.env.local", source: "ignored by git" },
];

/** A project without a setup of its own is from before setup existed: every step is done. */
function setupView(setup: MockSetup | undefined, settings: ProjectSettingsView): ProjectSetupView {
  const statusOf = (step: string): SetupStepStatus =>
    setup === undefined ? "done" : (setup.steps[step] ?? "todo");
  const harnessDone = statusOf("harness") === "done";
  const steps: SetupStep[] = [
    { owner: "core", step: "harness", status: harnessDone ? "done" : "todo" },
    { owner: "harness", step: "pi:skills", title: "Skills", status: statusOf("pi:skills") },
    {
      owner: "harness",
      step: "pi:extensions",
      title: "Extensions",
      status: statusOf("pi:extensions"),
    },
    { owner: "core", step: "checks", status: statusOf("checks") },
    { owner: "core", step: "worktree", status: statusOf("worktree") },
  ];
  return {
    phase: setup?.phase ?? "done",
    defaultHarness: harnessDone ? settings.harness : null,
    steps,
    detected: DETECTED,
    checks: settings.checkCommands,
    worktree: settings.worktreeSetup,
    proposals: [],
  };
}

export function projectSetupHandlers(state: SettingsMockState): AnyHandler[] {
  const settingsOf = (id: string): ProjectSettingsView | undefined =>
    state.projects.some((project) => project.id === id && project.removedAt === undefined)
      ? state.projectSettings.get(id)
      : undefined;
  const noProject = () =>
    mockError({ status: 404, code: "not_found", message: "No such project." });
  return [
    mockContractRoute("getProjectSetup", ({ params }) => {
      const settings = settingsOf(params.id);
      return settings === undefined
        ? noProject()
        : setupView(state.projectSetups.get(params.id), settings);
    }),
    mockContractRoute("putProjectSetup", ({ body, params }) => {
      const current = settingsOf(params.id);
      if (current === undefined) return noProject();
      const settings: ProjectSettingsView = {
        ...current,
        harness: body.defaultHarness ?? current.harness,
        checkCommands: body.checks ?? current.checkCommands,
        worktreeSetup: body.worktree ?? current.worktreeSetup,
      };
      state.projectSettings.set(params.id, settings);
      const before = state.projectSetups.get(params.id);
      const setup: MockSetup | undefined =
        before === undefined
          ? undefined
          : {
              phase: body.phase ?? before.phase,
              steps: {
                ...before.steps,
                ...Object.fromEntries((body.steps ?? []).map((one) => [one.step, one.status])),
              },
            };
      if (setup !== undefined) state.projectSetups.set(params.id, setup);
      return setupView(setup, settings);
    }),
  ];
}
