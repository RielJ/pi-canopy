/**
 * First-time project setup (pi-kit PS). The steps save to the project's settings, which Settings
 * edits too (PS-6); only the progress has a record of its own. List it after the settings feature.
 */
import type { ProjectId } from "@pi-canopy/shared/keys";
import type { Project } from "@pi-canopy/shared/projects/project";
import type {
  CheckCommands,
  DetectedSetupValue,
  ProjectSetupView,
  PutProjectSetupRequest,
  SetupStep,
  SetupStepStatus,
} from "@pi-canopy/shared/project-setup/project-setup";
import { contractRoutes } from "@pi-canopy/shared/routes";
import { ApiRouteError } from "@/app/errors";
import type { ApiEnv, ServerFeature } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import type { SettingsFeature } from "@/features/settings/feature";
import { detectSetup } from "./detect-setup";
import { createSetupRecords, type SetupRecord } from "./setup-records";

const invalid = (message: string): ApiRouteError =>
  new ApiRouteError({ status: 400, code: "invalid", message });
const notFound = (message: string): ApiRouteError =>
  new ApiRouteError({ status: 404, code: "not_found", message });

export function createProjectSetupFeature({
  settings: settingsFeature,
  registry,
}: {
  settings: Pick<SettingsFeature, "settings">;
  registry: HarnessRegistry;
}): ServerFeature {
  return {
    name: "project-setup",
    routes({ api, store }) {
      const settings = settingsFeature.settings();
      const setups = createSetupRecords({ store });

      const liveProject = (id: ProjectId): Project => {
        const project = settings.getProject(id);
        if (project === undefined || project.removedAt !== undefined) {
          throw notFound(`No project ${id}`);
        }
        return project;
      };
      const settingsOf = (id: ProjectId) => {
        const found = settings.projectSettings(id);
        if (found === undefined) throw notFound(`No project ${id}`);
        return found;
      };

      /** Core's steps with the ones `harness` adds after the first (PS-H). */
      async function stepsOf(args: {
        readonly project: Project;
        readonly harness: string;
        readonly record: SetupRecord;
      }): Promise<SetupStep[]> {
        const { project, harness, record } = args;
        const found = registry.get(harness);
        const own = found.ok ? found.value.capabilities.setupSteps : undefined;
        const added = own?.on === true ? await own.setupSteps({ cwd: project.path }) : [];
        const statusOf = (step: string): SetupStepStatus => record.steps[step] ?? "todo";
        return [
          {
            owner: "core",
            step: "harness",
            status: statusOf("harness") === "done" ? "done" : "todo",
          },
          ...added.map((step) => ({ ...step, status: record.steps[step.step] ?? step.status })),
          { owner: "core", step: "checks", status: statusOf("checks") },
          { owner: "core", step: "worktree", status: statusOf("worktree") },
        ];
      }

      async function view(project: Project): Promise<ProjectSetupView> {
        const record = setups.get(project.id);
        const { harness, checkCommands, worktreeSetup } = settingsOf(project.id);
        const [steps, detected] = await Promise.all([
          stepsOf({ project, harness, record }),
          detectSetup(project.path),
        ]);
        return {
          phase: record.phase,
          defaultHarness: record.steps["harness"] === "done" ? harness : null,
          steps,
          detected,
          checks: checkCommands,
          worktree: worktreeSetup,
          proposals: [],
        };
      }

      /**
       * What Finish later saves for the steps nobody reached. Never the files to copy: those can be
       * secrets, and only the list the user saved copies them (PS-5).
       */
      async function unreached(project: Project): Promise<{
        readonly checks?: CheckCommands;
        readonly install?: string;
      }> {
        const { steps } = setups.get(project.id);
        const detected = await detectSetup(project.path);
        const valueOf = (field: DetectedSetupValue["field"]): string | undefined =>
          detected.find((one) => one.field === field)?.value;
        const isOpen = (step: string): boolean => (steps[step] ?? "todo") === "todo";
        const install = isOpen("worktree") ? valueOf("install") : undefined;
        return {
          ...(isOpen("checks")
            ? {
                checks: {
                  test: valueOf("test"),
                  lint: valueOf("lint"),
                  typecheck: valueOf("typecheck"),
                },
              }
            : {}),
          ...(install === undefined ? {} : { install }),
        };
      }

      async function save(project: Project, body: PutProjectSetupRequest): Promise<void> {
        const { defaultHarness, checks, worktree, phase, steps = [], proposals = [] } = body;
        if (defaultHarness !== undefined && !registry.get(defaultHarness).ok) {
          throw invalid(`${defaultHarness} is not installed`);
        }
        const [proposal] = proposals;
        if (proposal !== undefined) throw notFound(`No proposal ${proposal.id}`);
        const known = await stepsOf({
          project,
          harness: defaultHarness ?? settingsOf(project.id).harness,
          record: setups.get(project.id),
        });
        const unknown = steps.find(({ step }) => !known.some((one) => one.step === step));
        if (unknown !== undefined) throw invalid(`No setup step ${unknown.step}`);
        const found = phase === "paused" ? await unreached(project) : {};

        // Read again: another tab may have saved while the harness listed its steps.
        settings.transaction(() => {
          liveProject(project.id);
          const current = settingsOf(project.id);
          settings.putProjectSettings({
            id: project.id,
            settings: {
              ...current,
              harness: defaultHarness ?? current.harness,
              // A command the user already saved, here or in Settings, wins over a found one.
              checkCommands: checks ?? { ...found.checks, ...current.checkCommands },
              worktreeSetup: worktree ?? {
                ...current.worktreeSetup,
                install: current.worktreeSetup.install ?? found.install ?? null,
              },
            },
          });
          const record = setups.get(project.id);
          setups.put(project.id, {
            phase: phase ?? record.phase,
            steps: {
              ...record.steps,
              ...Object.fromEntries(steps.map(({ step, status }) => [step, status])),
              ...(defaultHarness === undefined ? {} : { harness: "done" }),
            },
          });
        });
      }

      registerRoute<typeof contractRoutes.getProjectSetup, ApiEnv>(
        api,
        contractRoutes.getProjectSetup,
        ({ params }) => view(liveProject(params.id)),
      );
      registerRoute<typeof contractRoutes.putProjectSetup, ApiEnv>(
        api,
        contractRoutes.putProjectSetup,
        async ({ params, body }) => {
          const project = liveProject(params.id);
          await save(project, body);
          return view(liveProject(params.id));
        },
      );
    },
  };
}
