import { describe, expect, it } from "vitest";
import { backgroundRunRoutes } from "../background-runs/background-run-routes";
import { cardRoutes } from "../cards/card-routes";
import { changesRoutes } from "../changes/changes-routes";
import { deviceRoutes } from "../devices/device-routes";
import { growRoutes } from "../grow/grow-routes";
import { installRoutes } from "../installs/install-routes";
import { metricsRoutes } from "../metrics/metrics-routes";
import { previewRoutes } from "../previews/preview-routes";
import { needsYouRoutes } from "../needs-you/needs-you-routes";
import { projectSetupRoutes } from "../project-setup/project-setup-routes";
import { projectRoutes } from "../projects/project-routes";
import { reviewRoutes } from "../review/review-routes";
import { contractRoutes, type ContractRouteName } from "../routes";
import { modelRoutes } from "../settings/model-routes";
import { settingsRoutes } from "../settings/settings-routes";
import { sidePanelRoutes } from "../side-panel/side-panel-routes";
import { taskRoutes } from "../tasks/task-routes";
import { terminalRoutes } from "../terminal/terminal-routes";
import { planRoutes } from "../threads/plan-routes";
import { threadActionRoutes } from "../threads/thread-action-routes";
import {
  ListRowsQuerySchema,
  ListRowsResponseSchema,
  threadRoutes,
} from "../threads/thread-routes";
import { treeRoutes } from "../tree/tree-routes";

/** Every feature route object, by name, as `contractRoutes` spreads them. */
const featureRoutes = {
  treeRoutes,
  threadRoutes,
  threadActionRoutes,
  planRoutes,
  sidePanelRoutes,
  modelRoutes,
  projectRoutes,
  settingsRoutes,
  installRoutes,
  deviceRoutes,
  taskRoutes,
  backgroundRunRoutes,
  cardRoutes,
  terminalRoutes,
  previewRoutes,
  growRoutes,
  metricsRoutes,
  changesRoutes,
  reviewRoutes,
  needsYouRoutes,
  projectSetupRoutes,
};

/** The pi-kit routes (CP3b-K0), each deferred until its slice ships. */
const PI_KIT_ROUTE_NAMES = [
  "approveReview",
  "changes",
  "getProjectSetup",
  "getReviewDraft",
  "needsYou",
  "putProjectSetup",
  "putReviewDraft",
  "sendReview",
  "treeChanges",
] as const satisfies readonly ContractRouteName[];

/** The route names before the table was split by feature, sorted. */
const ROUTE_NAMES_BEFORE_SPLIT = [
  "abort",
  "abortTerminal",
  "acceptTag",
  "addBranch",
  "addProject",
  "addTaskBlocker",
  "agentResolveIntegration",
  "answerAsk",
  "answerCard",
  "applyInstallUpdate",
  "backgroundMemberFile",
  "browseFs",
  "cancelFork",
  "checkInstallUpdates",
  "cleanupFeature",
  "closeTask",
  "closeTerminalTab",
  "closeTree",
  "compact",
  "compactTerminal",
  "complete",
  "confirmFeatureComplete",
  "createPairLink",
  "createTask",
  "createTerminalTab",
  "createTree",
  "decideApproval",
  "decideOutsideRead",
  "deleteTask",
  "deleteThread",
  "diff",
  "discardPlan",
  "dismissTag",
  "drop",
  "file",
  "fork",
  "gateLog",
  "getGlobalSettings",
  "getProjectChecks",
  "getProjectSettings",
  "getStatus",
  "getTask",
  "gitInit",
  "install",
  "launchPlan",
  "listArchivedRoots",
  "listBackgroundRuns",
  "listBranches",
  "listChats",
  "listExtensions",
  "listHarnesses",
  "listModels",
  "listProjectCards",
  "listProjects",
  "listRows",
  "listSkills",
  "listTasks",
  "listTerminalTabs",
  "listTrees",
  "mergeFeature",
  "overview",
  "patchTask",
  "patchThread",
  "previewInstall",
  "previewInstallUpdate",
  "previewLog",
  "pull",
  "pullForkGroup",
  "putGlobalSettings",
  "putProjectChecks",
  "putProjectSettings",
  "readSkillFile",
  "refreshPreview",
  "removeProject",
  "removeTaskBlocker",
  "reopen",
  "reopenTask",
  "reopenTree",
  "rerunGate",
  "resolveIntegration",
  "restartServer",
  "restartStatus",
  "restorePlan",
  "retry",
  "searchPackageCatalog",
  "searchSkillCatalog",
  "sendMessage",
  "sendTerminal",
  "setDenyList",
  "setSmallModel",
  "setTerminalModel",
  "setTerminalThinking",
  "sideQuest",
  "split",
  "startPreview",
  "startProjectImprove",
  "startThread",
  "startUpdate",
  "stopAllProject",
  "stopPreview",
  "terminalCommands",
  "terminalHistory",
  "threadHeader",
  "threadPreviews",
  "treeMetrics",
  "undoFileTask",
  "uninstall",
  "updatePlan",
  "updateProject",
  "updateStatus",
];

describe("contractRoutes", () => {
  const entries = Object.entries(contractRoutes);

  it("has unique method + path pairs", () => {
    const seen = entries.map(([, r]) => `${r.method} ${r.path}`);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it("defines no key in two feature route objects", () => {
    const owners = new Map<string, string[]>();
    for (const [feature, routes] of Object.entries(featureRoutes)) {
      for (const name of Object.keys(routes))
        owners.set(name, [...(owners.get(name) ?? []), feature]);
    }
    const duplicated = [...owners].filter(([, features]) => features.length > 1);
    expect(duplicated).toEqual([]);
  });

  it("counts the keys of every feature object", () => {
    const total = Object.values(featureRoutes).reduce(
      (n, routes) => n + Object.keys(routes).length,
      0,
    );
    expect(Object.keys(contractRoutes)).toHaveLength(total);
  });

  it("keeps the route names it had before the split", () => {
    expect(Object.keys(contractRoutes).sort()).toEqual(
      [...ROUTE_NAMES_BEFORE_SPLIT, ...PI_KIT_ROUTE_NAMES].sort(),
    );
  });

  it("marks every pi-kit route deferred, bar the built ones", () => {
    const built = PI_KIT_ROUTE_NAMES.filter((name) => !("deferred" in contractRoutes[name]));
    expect(built.toSorted()).toEqual([
      "approveReview",
      "changes",
      "getReviewDraft",
      "needsYou",
      "putReviewDraft",
      "sendReview",
      "treeChanges",
    ]);
  });

  it("gives every mutating route a body", () => {
    const missing = entries.filter(([, r]) => r.method !== "GET" && !("body" in r)).map(([n]) => n);
    expect(missing).toEqual([]);
  });

  it("declares GET /threads/:id/rows with a `before` key", () => {
    expect(contractRoutes.listRows.method).toBe("GET");
    expect(contractRoutes.listRows.path).toBe("/threads/:id/rows");
    expect(ListRowsQuerySchema.parse({ before: "a:1" }).before).toBe("a:1");
    expect(ListRowsQuerySchema.parse({}).limit).toBe(50);
    expect(ListRowsQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(ListRowsResponseSchema.safeParse({ rows: [] }).success).toBe(false);
  });

  it("marks deferred routes and leaves built ones unmarked", () => {
    const deferredNames = entries.filter(([, r]) => "deferred" in r).map(([n]) => n);
    expect(deferredNames.length).toBeGreaterThan(0);
    expect(contractRoutes.listRows).not.toHaveProperty("deferred");
  });

  it("drops the routes Q13 removes", () => {
    const names = Object.keys(contractRoutes);
    for (const dropped of ["graph", "next", "listPlans", "listEntries", "threadStats"]) {
      expect(names).not.toContain(dropped);
    }
  });
});
