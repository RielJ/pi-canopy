import { backgroundRunRoutes } from "./background-runs/background-run-routes";
import { cardRoutes } from "./cards/card-routes";
import { changesRoutes } from "./changes/changes-routes";
import { deviceRoutes } from "./devices/device-routes";
import { growRoutes } from "./grow/grow-routes";
import { installRoutes } from "./installs/install-routes";
import { metricsRoutes } from "./metrics/metrics-routes";
import { previewRoutes } from "./previews/preview-routes";
import { needsYouRoutes } from "./needs-you/needs-you-routes";
import { projectSetupRoutes } from "./project-setup/project-setup-routes";
import { projectRoutes } from "./projects/project-routes";
import { reviewRoutes } from "./review/review-routes";
import type { ContractRoute } from "./route";
import { modelRoutes } from "./settings/model-routes";
import { settingsRoutes } from "./settings/settings-routes";
import { sidePanelRoutes } from "./side-panel/side-panel-routes";
import { taskRoutes } from "./tasks/task-routes";
import { terminalRoutes } from "./terminal/terminal-routes";
import { planRoutes } from "./threads/plan-routes";
import { threadActionRoutes } from "./threads/thread-action-routes";
import { threadRoutes } from "./threads/thread-routes";
import { savedSessionRoutes } from "./tree/saved-sessions";
import { treeRoutes } from "./tree/tree-routes";

/**
 * The route table of the UI-first contract, composed from the feature route objects. `path` is
 * relative to `/api`. Routes the audit drops (Q13) are absent: `graph`, `next` and `listPlans`
 * (sync replaces them), `listThreads` and `tracker` (now `listChats`), `listEntries` (now
 * `listRows`), `threadStats` (now `overview`), `terminalModels` (now `listModels` with
 * `?harness=`), and the engine routes (now `listHarnesses`).
 *
 * Spreading overwrites a duplicate key silently; `__tests__/routes.test.ts` checks for one.
 */
export const contractRoutes = {
  ...treeRoutes,
  ...savedSessionRoutes,
  ...threadRoutes,
  ...threadActionRoutes,
  ...planRoutes,
  ...sidePanelRoutes,
  ...modelRoutes,
  ...projectRoutes,
  ...settingsRoutes,
  ...installRoutes,
  ...deviceRoutes,
  ...taskRoutes,
  ...backgroundRunRoutes,
  ...cardRoutes,
  ...terminalRoutes,
  ...previewRoutes,
  ...growRoutes,
  ...metricsRoutes,
  ...changesRoutes,
  ...reviewRoutes,
  ...needsYouRoutes,
  ...projectSetupRoutes,
} as const satisfies Record<string, ContractRoute>;

export type ContractRouteName = keyof typeof contractRoutes;

/** Routes whose body may carry base64 images. */
export const CONTRACT_IMAGE_BODY_ROUTES = [
  "sendMessage",
  "createTree",
  "startProjectImprove",
  "sendTerminal",
  "sendSetupMessage",
] as const satisfies readonly ContractRouteName[];
