/**
 * Settings: owns the server's one `SettingsStore` and serves the project settings, global settings
 * and check rules. List it before the features that read settings; they reach the store through
 * `settings()`.
 */
import type { HarnessId } from "@pi-canopy/shared/harness";
import type { ProjectId } from "@pi-canopy/shared/keys";
import type { Project } from "@pi-canopy/shared/projects/project";
import { contractRoutes } from "@pi-canopy/shared/routes";
import { ApiRouteError } from "@/app/errors";
import type { ApiEnv, ServerFeature } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import { resolveBaseBranch } from "@/features/projects/project-repo";
import { findPiCheckBin } from "./pi-check-bin";
import { readProjectChecks, writeProjectChecks } from "./project-checks";
import { createSettingsStore, type SettingsStore } from "./settings-store";

export interface SettingsFeature extends ServerFeature {
  /** Throws before `routes` has run. */
  settings(): SettingsStore;
}

const projectNotFound = (id: ProjectId): ApiRouteError =>
  new ApiRouteError({ status: 404, code: "not_found", message: `No project ${id}` });

const checksUnavailable = (message: string): ApiRouteError =>
  new ApiRouteError({ status: 503, code: "catalog_unavailable", message });

export function createSettingsFeature({
  defaultHarness,
  piCheckBin = findPiCheckBin,
  onSaved = () => {},
}: {
  /** The harness of settings nobody has saved yet. */
  defaultHarness: HarnessId;
  /** Asked on every request, so installing pi-check needs no restart. */
  piCheckBin?: () => string | undefined;
  /** Runs after project or global settings were saved. */
  onSaved?: () => void;
}): SettingsFeature {
  let opened: SettingsStore | undefined;
  return {
    name: "settings",
    settings() {
      if (opened === undefined) throw new Error("the settings feature has not opened its store");
      return opened;
    },
    routes({ api, store }) {
      const settings = createSettingsStore({ store, defaultHarness });
      opened = settings;

      const liveProject = (id: ProjectId): Project => {
        const project = settings.getProject(id);
        if (project === undefined || project.removedAt !== undefined) throw projectNotFound(id);
        return project;
      };

      registerRoute<typeof contractRoutes.getProjectSettings, ApiEnv>(
        api,
        contractRoutes.getProjectSettings,
        ({ params }) => {
          const view = settings.projectSettings(liveProject(params.id).id);
          if (view === undefined) throw projectNotFound(params.id);
          return { settings: view };
        },
      );
      registerRoute<typeof contractRoutes.putProjectSettings, ApiEnv>(
        api,
        contractRoutes.putProjectSettings,
        async ({ params, body }) => {
          const { path, baseBranch } = liveProject(params.id);
          // Only a new branch is checked: one deleted since must not block the other settings.
          if (body.settings.baseBranch !== baseBranch) {
            const branch = await resolveBaseBranch({ path, wanted: body.settings.baseBranch });
            if (branch.kind === "invalid") {
              throw new ApiRouteError({
                status: 400,
                code: "repo_invalid",
                message: branch.message,
              });
            }
          }
          const saved = settings.putProjectSettings({ id: params.id, settings: body.settings });
          if (saved === undefined) throw projectNotFound(params.id);
          onSaved();
          return { settings: saved };
        },
      );
      registerRoute<typeof contractRoutes.getGlobalSettings, ApiEnv>(
        api,
        contractRoutes.getGlobalSettings,
        () => ({ settings: settings.globalSettings() }),
      );
      registerRoute<typeof contractRoutes.putGlobalSettings, ApiEnv>(
        api,
        contractRoutes.putGlobalSettings,
        ({ body }) => {
          const saved = settings.putGlobalSettings(body.settings);
          onSaved();
          return { settings: saved };
        },
      );
      registerRoute<typeof contractRoutes.getProjectChecks, ApiEnv>(
        api,
        contractRoutes.getProjectChecks,
        ({ params }) => readProjectChecks({ bin: piCheckBin(), repo: liveProject(params.id).path }),
      );
      registerRoute<typeof contractRoutes.putProjectChecks, ApiEnv>(
        api,
        contractRoutes.putProjectChecks,
        async ({ params, body }) => {
          const { path } = liveProject(params.id);
          const bin = piCheckBin();
          if (bin === undefined) throw checksUnavailable("pi-check is not installed");
          try {
            return await writeProjectChecks({ bin, repo: path, config: body.config });
          } catch (error) {
            throw checksUnavailable(error instanceof Error ? error.message : String(error));
          }
        },
      );
    },
  };
}
