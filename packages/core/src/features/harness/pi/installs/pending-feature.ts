/**
 * The install routes until the settings store (CP6) lets {@link createInstallsFeature} run: each
 * answers 501 `not_built` instead of a 404 (the conformance bar). Replace this feature with the
 * real one in `composeFeatures` when CP6 lands.
 */
import { contractRoutes } from "@pi-canopy/shared/routes";
import { notBuilt } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";

const INSTALL_ROUTES = [
  "previewInstall",
  "install",
  "checkInstallUpdates",
  "previewInstallUpdate",
  "applyInstallUpdate",
  "uninstall",
] as const;

export function createInstallsPendingFeature(): ServerFeature {
  return {
    name: "installs-pending",
    routes({ api }) {
      for (const key of INSTALL_ROUTES) {
        const route = contractRoutes[key];
        api.on(route.method, route.path, () => notBuilt({ route: key }));
      }
    },
  };
}
