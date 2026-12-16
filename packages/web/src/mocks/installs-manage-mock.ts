import { ApiErrorSchema, type ApiError } from "@pi-canopy/shared/contract/errors";
import type {
  AvailableUpdate,
  InstallRef,
  InstallTarget,
  UpdatePreview,
} from "@pi-canopy/shared/contract/installs/install";
import type {
  ExtensionView,
  SkillView,
} from "@pi-canopy/shared/contract/installs/skills-extensions";
import type { LiveThreadRef } from "@pi-canopy/shared/contract/projects/project";
import { HttpResponse, type AnyHandler } from "msw";
import { mockContractRoute, mockError, type MockErrorResponse } from "./mock-route";
import type { SettingsMockState } from "./settings-mock";

const HOME = "/Users/dev";
const AGENT = `${HOME}/.pi/agent`;
const REPO = `${HOME}/code/pi-canopy`;

/** Canopy-installed skills for the manage rows: project, global, and one bundled in a package. */
export const MANAGED_SKILLS: Omit<SkillView, "mode">[] = [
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
  /** Refs the next uninstall fails for, with `install_failed` output. Keyed by {@link mockRefKey}. */
  failUninstall: Set<string>;
  /** Newer versions Check for updates reports, keyed by {@link mockRefKey}. */
  available: Map<string, AvailableUpdate>;
  /** Refs whose check fails, with the reason. */
  failCheck: Map<string, string>;
  /** Staged previews by id. */
  previews: Map<string, UpdatePreview>;
  /** What `GET /server/restart` answers, and how many probes fail after a restart. */
  restart: {
    supervised: boolean;
    runningThreads: LiveThreadRef[];
    /** Probes that answer with a network error after `POST /server/restart` (the server is down). */
    downProbes: number;
    restarts: number;
  };
  /** Every request, for tests. */
  requests: { route: string; body: unknown }[];
}

export function createInstallsManageMockState(
  settings: SettingsMockState,
): InstallsManageMockState {
  return {
    settings,
    failUninstall: new Set(),
    available: new Map(
      MANAGED_UPDATES.map(({ target, update }) => [mockRefKey(update.ref, target), update]),
    ),
    failCheck: new Map(),
    previews: new Map(),
    restart: {
      supervised: true,
      runningThreads: [
        { id: "t-run-1", rootId: "t-run-1", title: "Port the recall tool", reason: "running" },
        { id: "t-run-2", rootId: "t-run-1", title: "Write the layout bench", reason: "running" },
      ],
      downProbes: 0,
      restarts: 0,
    },
    requests: [],
  };
}

/** `scope:kind:name-or-source`: the key {@link InstallsManageMockState}'s maps use. */
export function mockRefKey(ref: InstallRef, target: Pick<InstallTarget, "scope">) {
  return `${target.scope}:${ref.kind}:${refId(ref)}`;
}

/** Updates the mock offers by default: one project skill and one global package. */
const MANAGED_UPDATES: { target: Pick<InstallTarget, "scope">; update: AvailableUpdate }[] = [
  {
    target: { scope: "project" },
    update: {
      ref: { kind: "skill", name: "commit-style" },
      current: "3f9c2a1b7e4d5c6a8b9f0e1d2c3b4a5f6e7d8c9b",
      latest: "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678",
    },
  },
  {
    target: { scope: "global" },
    update: {
      ref: { kind: "package", source: "npm:pi-web-search" },
      current: "0.3.2",
      latest: "0.4.0",
    },
  },
];

const SKILL_DIFF = [
  "--- a/SKILL.md",
  "+++ b/SKILL.md",
  "@@ -1,6 +1,7 @@",
  " ---",
  " name: commit-style",
  "-description: Write Conventional Commits.",
  "+description: Write Conventional Commits with a package scope and a Slice trailer.",
  " ---",
  " ",
  " Use the package as the scope.",
  "+Add a `Slice:` trailer.",
].join("\n");

const PACKAGE_DIFF = [
  "--- a/package.json",
  "+++ b/package.json",
  "@@ -2,8 +2,9 @@",
  '   "name": "pi-web-search",',
  '-  "version": "0.3.2",',
  '+  "version": "0.4.0",',
  '   "dependencies": {',
  '-    "undici": "^6.19.0"',
  '+    "undici": "^7.2.0",',
  '+    "linkedom": "^0.18.5"',
  "   },",
  '   "scripts": {',
  '+    "postinstall": "node scripts/fetch-model.js"',
  "   }",
].join("\n");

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
    mockContractRoute("uninstall", ({ body }) => {
      state.requests.push({ route: "uninstall", body });
      if (state.failUninstall.delete(mockRefKey(body.ref, body.target))) {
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
      state.available.delete(mockRefKey(body.ref, body.target));
      return result;
    }),
    mockContractRoute("checkInstallUpdates", ({ body }) => {
      state.requests.push({ route: "checkInstallUpdates", body });
      const prefix = `${body.target.scope}:${body.kind}:`;
      const pick = <T>(map: Map<string, T>) =>
        [...map].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value }));
      return {
        updates: pick(state.available).map(({ value }) => value),
        failed: pick(state.failCheck).map(({ key, value }) => ({
          ref:
            body.kind === "skill"
              ? { kind: "skill" as const, name: key.slice(prefix.length) }
              : { kind: "package" as const, source: key.slice(prefix.length) },
          message: value,
        })),
      };
    }),
    mockContractRoute("previewInstallUpdate", ({ body }) => {
      state.requests.push({ route: "previewInstallUpdate", body });
      const update = state.available.get(mockRefKey(body.ref, body.target));
      if (update === undefined) {
        return mockError({ status: 404, code: "not_found", message: "No update to preview." });
      }
      const preview: UpdatePreview = {
        previewId: `preview-${state.previews.size + 1}`,
        ref: body.ref,
        target: body.target,
        from: update.current,
        to: update.latest,
        diff: body.ref.kind === "skill" ? SKILL_DIFF : PACKAGE_DIFF,
        expiresAt: Date.now() + 10 * 60_000,
      };
      state.previews.set(preview.previewId, preview);
      return preview;
    }),
    mockContractRoute("applyInstallUpdate", ({ body }) => {
      state.requests.push({ route: "applyInstallUpdate", body });
      const preview = state.previews.get(body.previewId);
      if (preview === undefined) {
        return mockError({ status: 404, code: "not_found", message: "The preview expired." });
      }
      if (preview.target.scope === "global" && !body.globalConfirmed) {
        return mockError({
          status: 400,
          code: "invalid",
          message: "Confirm the global update.",
        });
      }
      state.previews.delete(body.previewId);
      state.available.delete(mockRefKey(preview.ref, preview.target));
      const extension = state.settings.extensions.find(
        (item) =>
          preview.ref.kind === "package" &&
          item.source === "package" &&
          sameScope(item.scope, preview.target) &&
          unversioned(item.id.replace(/^package:/, "")) === preview.ref.source,
      );
      if (extension !== undefined && preview.ref.kind === "package") {
        extension.id = `package:${preview.ref.source}@${preview.to}`;
      }
      return { installed: [], toolsNeedRestart: preview.ref.kind === "package" };
    }),
    mockContractRoute("restartStatus", () => {
      const { restart } = state;
      if (restart.downProbes > 0) {
        restart.downProbes -= 1;
        return HttpResponse.error();
      }
      return { supervised: restart.supervised, runningThreads: restart.runningThreads };
    }),
    mockContractRoute("restartServer", ({ body }) => {
      state.requests.push({ route: "restartServer", body });
      const { restart } = state;
      if (!restart.supervised) {
        return mockError({ status: 409, code: "conflict", message: "Not started by a recipe." });
      }
      restart.restarts += 1;
      restart.downProbes = 2;
      restart.runningThreads = [];
      // The new server loaded every package's tools.
      for (const extension of state.settings.extensions) delete extension.toolsNeedRestart;
      return { ok: true };
    }),
  ];
}
