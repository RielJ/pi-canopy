/**
 * `GET /status?projectId=` (loop factory FR-Q3, FR-U1): the ⋯ menu status card's Runs, Queue,
 * Version, env and Model. The Server row comes from the sync socket.
 *
 * Fills what core knows: `running` counts the threads with a run going (of the project, or every
 * thread), the build counts are 0 until core has a build queue, `buildLimit` is the project's
 * setting or the global cap, and `model` is the project default over the global one. An unknown
 * `projectId` has no project level, as in the old server.
 */
import { contractRoutes } from "@pi-canopy/shared/routes";
import { effectiveDefaultModel } from "@pi-canopy/shared/settings/project-settings";
import type { ApiEnv, ServerFeature } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import type { HarnessRegistry } from "@/features/harness/registry/registry";
import { liveThreads } from "@/features/projects/live-work";
import type { SettingsFeature } from "@/features/settings/feature";
import type { TreesFeature } from "@/features/trees/feature";
import { type BuildInfo, readBuildInfo } from "./build-info";

export function createStatusFeature({
  settings,
  trees,
  registry,
  build = () => readBuildInfo(),
}: {
  settings: Pick<SettingsFeature, "settings">;
  trees: Pick<TreesFeature, "parts">;
  registry: HarnessRegistry;
  /** Default: {@link readBuildInfo} (short git commit of the checkout, `NODE_ENV`). */
  build?: () => Promise<BuildInfo>;
}): ServerFeature {
  return {
    name: "status",
    routes({ api }) {
      // Read once: the build does not change while the server runs.
      const ready = build();
      registerRoute<typeof contractRoutes.getStatus, ApiEnv>(
        api,
        contractRoutes.getStatus,
        async ({ query }) => {
          const store = settings.settings();
          const { projectId } = query;
          const project = projectId === undefined ? undefined : store.projectSettings(projectId);
          const global = store.globalSettings();
          const live = await liveThreads({ records: trees.parts().records, registry, projectId });
          const model = effectiveDefaultModel({ global, project: project ?? {} });
          return {
            ...(await ready),
            running: live.filter((thread) => thread.reason === "running").length,
            queued: 0,
            buildsRunning: 0,
            ...(projectId === undefined
              ? {}
              : { buildLimit: project?.buildLimit ?? global.buildCap }),
            ...(model === null ? {} : { model }),
          };
        },
      );
    },
  };
}
