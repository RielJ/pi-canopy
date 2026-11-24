import { ApiErrorSchema, type ApiError } from "@pi-canopy/shared/api/endpoints";
import type { ExtensionView } from "@pi-canopy/shared/extensions/extension-view";
import type { InstallRef, InstallTarget } from "@pi-canopy/shared/installs/install";
import type { SkillView } from "@pi-canopy/shared/skills/skill-view";
import { HttpResponse, type AnyHandler } from "msw";
import { mockError, mockRoute, type MockErrorResponse } from "./mock-route";
import type { SettingsMockState } from "./settings-mock";

const HOME = "/Users/dev";
const AGENT = `${HOME}/.pi/agent`;
const REPO = `${HOME}/code/pi-canopy`;

/** Canopy-installed skills for the manage rows: project, global, and one bundled in a package. */
export const MANAGED_SKILLS: Omit<SkillView, "enabled">[] = [
  {
    name: "commit-style",
    description: "Write Conventional Commits with a package scope and a Slice trailer.",
    path: `${REPO}/.pi/skills/commit-style/SKILL.md`,
    scope: "project",
    missing: false,
    installedBy: "canopy",
  },
  {
    name: "frontend-design",
    description: "Distinctive, production-grade frontend interfaces.",
    path: `${AGENT}/skills/frontend-design/SKILL.md`,
    scope: "global",
    missing: false,
    installedBy: "canopy",
  },
  {
    name: "lint-rules",
    description: "Write oxlint rules whose message names the fix.",
    path: `${REPO}/.pi/npm/node_modules/@acme/pi-lint-kit/skills/lint-rules/SKILL.md`,
    scope: "project",
    missing: false,
    installedBy: "canopy",
    fromPackage: "npm:@acme/pi-lint-kit@1.4.0",
  },
];

/** Canopy-installed pi packages: one project package whose tools wait for a restart, one global. */
export const MANAGED_EXTENSIONS: Omit<ExtensionView, "enabled">[] = [
  {
    id: "package:npm:@acme/pi-lint-kit@1.4.0",
    path: `${REPO}/.pi/npm/node_modules/@acme/pi-lint-kit/index.ts`,
    source: "package",
    scope: "project",
    installedBy: "canopy",
    level: "supported",
    skipped: [],
    toolsNeedRestart: true,
  },
  {
    id: "package:npm:pi-web-search@0.3.2",
    path: `${AGENT}/npm/node_modules/pi-web-search/index.ts`,
    source: "package",
    scope: "global",
    installedBy: "canopy",
    level: "partial",
    skipped: ["registerCommand"],
  },
];

/** Adds {@link MANAGED_SKILLS} and {@link MANAGED_EXTENSIONS} to the settings mock's lists. */
export function addManagedFixtures(settings: SettingsMockState) {
  settings.skills.push(...structuredClone(MANAGED_SKILLS));
  settings.extensions.push(...structuredClone(MANAGED_EXTENSIONS));
}

/** The mock's state for updates, uninstall and restart, over the settings mock's lists. */
export interface InstallsManageMockState {
  settings: SettingsMockState;
  /** Refs the next uninstall fails for, with `install_failed` output. */
  failUninstall: Set<string>;
  /** Every request, for tests. */
  requests: { route: string; body: unknown }[];
}

export function createInstallsManageMockState(
  settings: SettingsMockState,
): InstallsManageMockState {
  return { settings, failUninstall: new Set(), requests: [] };
}

function unversioned(source: string): string {
  const npm = /^npm:(@[^/@]+\/[^@]+|[^@]+)(?:@.*)?$/.exec(source);
  return npm?.[1] === undefined ? source : `npm:${npm[1]}`;
}

function sameScope(scope: string, target: InstallTarget) {
  return scope === target.scope;
}

function refId(ref: InstallRef) {
  return ref.kind === "skill" ? ref.name : ref.source;
}

/** A 502 `install_failed` with the last lines of output (FR-31). */
function installFailed(message: string, outputTail: string[]): MockErrorResponse {
  // mockError's statuses stop at 500; the server sends install failures as 502.
  return HttpResponse.json<ApiError>(
    ApiErrorSchema.parse({ error: { code: "install_failed", message, outputTail } }),
    { status: 502 },
  );
}

/** Removes a canopy item from the lists; a package takes its bundled skills with it. */
function uninstall(state: InstallsManageMockState, ref: InstallRef, target: InstallTarget) {
  const { settings } = state;
  if (ref.kind === "skill") {
    const index = settings.skills.findIndex(
      (skill) =>
        skill.name === ref.name &&
        sameScope(skill.scope, target) &&
        skill.installedBy === "canopy" &&
        skill.fromPackage === undefined,
    );
    if (index < 0) return false;
    settings.skills.splice(index, 1);
    return { toolsNeedRestart: false };
  }
  const index = settings.extensions.findIndex(
    (extension) =>
      extension.source === "package" &&
      extension.installedBy === "canopy" &&
      sameScope(extension.scope, target) &&
      unversioned(extension.id.replace(/^package:/, "")) === ref.source,
  );
  if (index < 0) return false;
  const [removed] = settings.extensions.splice(index, 1);
  settings.skills = settings.skills.filter(
    (skill) => skill.fromPackage === undefined || unversioned(skill.fromPackage) !== ref.source,
  );
  return { toolsNeedRestart: removed?.toolsNeedRestart === true };
}

/**
 * Uninstall, Check for updates, Update and Restart over `state` (install spec W5–W7). Add these
 * to `createMockApi`'s handlers, after {@link addManagedFixtures} on the settings state.
 */
export function installsManageHandlers(state: InstallsManageMockState): AnyHandler[] {
  return [
    mockRoute("uninstall", ({ body }) => {
      state.requests.push({ route: "uninstall", body });
      const key = `${body.target.scope}:${body.ref.kind}:${refId(body.ref)}`;
      if (state.failUninstall.delete(key)) {
        return installFailed(`Could not remove ${refId(body.ref)}.`, [
          "npm ERR! code EACCES",
          `npm ERR! path ${REPO}/.pi/npm/node_modules`,
          "npm ERR! errno -13",
        ]);
      }
      const result = uninstall(state, body.ref, body.target);
      if (result === false) {
        return mockError({
          status: 409,
          code: "conflict",
          message: `${refId(body.ref)} was not installed by pi-canopy.`,
        });
      }
      return result;
    }),
  ];
}
