import { ApiErrorSchema, type ApiError } from "@pi-canopy/shared/errors";
import type {
  InstallPreview,
  InstallRequest,
  InstallTarget,
  InstalledItem,
  PackagePreview,
  PackageSearchResult,
  SkillPreviewItem,
  SkillSearchResult,
} from "@pi-canopy/shared/installs/install";
import type { SkillView } from "@pi-canopy/shared/installs/skills-extensions";
import { delay, HttpResponse, type AnyHandler } from "msw";
import { mockContractRoute, mockError, type MockErrorResponse } from "./mock-route";

/**
 * The Add dialog's routes (install spec W1–W4): catalog search, preview and install, with worst
 * cases. The query "down" fails the catalog; `acme/agent-skills` holds three skills (one clashes
 * in the target, one in the other scope); `acme/broken-skill` and `npm:pi-broken` fail to install
 * with an output tail; `npm:pi-postinstall-demo` has lifecycle scripts.
 */
export interface InstallsAddMockState {
  /** Staged previews by id, as the server keeps them until install or expiry. */
  previews: Map<string, InstallPreview>;
  /** Every install request that reached the mock, in order. */
  installs: InstallRequest[];
  /** Simulated latency of each reply; 0 in tests. */
  latencyMs: number;
  /** Epoch ms used for `expiresAt`. */
  now: number;
  /** After a skill install, so the app mock's skill list gets it as the server's would. */
  onSkill?: (skill: Omit<SkillView, "mode">) => void;
}

export function createInstallsAddMockState(
  options: Partial<Pick<InstallsAddMockState, "latencyMs" | "now" | "onSkill">> = {},
): InstallsAddMockState {
  return {
    previews: new Map(),
    installs: [],
    latencyMs: options.latencyMs ?? 0,
    now: options.now ?? Date.now(),
    ...(options.onSkill === undefined ? {} : { onSkill: options.onSkill }),
  };
}

const PREVIEW_TTL_MS = 15 * 60_000;
const PINNED_COMMIT = "4f9c2a1e8b7d6c5f4e3d2c1b0a9f8e7d6c5b4a39";
const GLOBAL_ROOT = "/Users/sam/.pi/agent";
const PROJECT_ROOT = "/Users/sam/code/pi-canopy";

const LONG_SKILL_NAME = "incident-response-runbook-for-multi-region-postgres-failover-drills";

export const SKILL_CATALOG: readonly SkillSearchResult[] = [
  {
    id: "vercel-labs/agent-skills/react-best-practices",
    source: "vercel-labs/agent-skills",
    skillId: "react-best-practices",
    name: "react-best-practices",
    installs: 48_213,
  },
  {
    id: "acme/agent-skills/release-notes",
    source: "acme/agent-skills",
    skillId: "release-notes",
    name: "release-notes",
    installs: 1_204,
  },
  {
    id: `acme/agent-skills/${LONG_SKILL_NAME}`,
    source: "acme/agent-skills",
    skillId: LONG_SKILL_NAME,
    name: LONG_SKILL_NAME,
    installs: 3,
  },
  {
    id: "react-native-community/skills/react-native-upgrade",
    source: "react-native-community/skills",
    skillId: "react-native-upgrade",
    name: "react-native-upgrade",
    installs: 9_870,
  },
  {
    id: "acme/broken-skill/broken-skill",
    source: "acme/broken-skill",
    skillId: "broken-skill",
    name: "broken-skill",
    installs: 0,
  },
];

export const PACKAGE_CATALOG: readonly PackageSearchResult[] = [
  {
    name: "pi-hello",
    version: "1.4.2",
    description: "Adds a hello tool and a /greet prompt. A tiny example of a pi package.",
    weeklyDownloads: 12_480,
    npmUrl: "https://www.npmjs.com/package/pi-hello",
    repositoryUrl: "https://github.com/earendil-works/pi-hello",
    publisher: "earendil",
  },
  {
    name: "pi-postinstall-demo",
    version: "0.3.0",
    description: "Builds a native helper in postinstall. Shows how install scripts are flagged.",
    weeklyDownloads: 214,
    npmUrl: "https://www.npmjs.com/package/pi-postinstall-demo",
    repositoryUrl: null,
    publisher: "acme",
  },
  {
    name: "@acme-enterprise-tooling/pi-extension-with-an-extremely-long-package-name-for-layout",
    version: "12.0.0-beta.17",
    description:
      "An extension whose description runs on and on to check that the result list wraps long text without pushing the downloads count out of view, even on a narrow phone screen.",
    weeklyDownloads: null,
    npmUrl: null,
    repositoryUrl: null,
    publisher: null,
  },
  {
    name: "pi-broken",
    version: "0.0.1",
    description: "Fails to install, for the failure state.",
    weeklyDownloads: 0,
    npmUrl: null,
    repositoryUrl: null,
    publisher: null,
  },
];

const BROKEN_OUTPUT_TAIL = [
  "npm warn deprecated inflight@1.0.6: This module is not supported, and leaks memory.",
  "npm error code E404",
  "npm error 404 Not Found - GET https://registry.npmjs.org/pi-broken-native - Not found",
  "npm error 404",
  "npm error 404  'pi-broken-native@^2.0.0' is not in this registry.",
  "npm error A complete log of this run can be found in: /Users/sam/.npm/_logs/2026-11-24T17_00_53_123Z-debug-0.log",
];

function skillMd(name: string, description: string): string {
  return [
    "---",
    `name: ${name}`,
    `description: ${description}`,
    "---",
    "",
    `# ${name}`,
    "",
    description,
    "",
    "## Steps",
    "",
    "1. Read the diff since the last tag: `git log --oneline v1.2.0..HEAD`.",
    "2. Group changes by **feature**, **fix** and **chore**.",
    "3. Write the notes to `CHANGELOG.md`.",
    "",
    "<script>alert('never runs')</script>",
  ].join("\n");
}

function skillFolder(target: InstallTarget, name: string): string {
  return target.scope === "global"
    ? `${GLOBAL_ROOT}/skills/${name}`
    : `${PROJECT_ROOT}/.pi/skills/${name}`;
}

function skillItem(
  target: InstallTarget,
  name: string,
  description: string,
  clash: SkillPreviewItem["clash"] = "none",
): SkillPreviewItem {
  return {
    name,
    description,
    skillMd: skillMd(name, description),
    files: ["SKILL.md", "scripts/collect.sh", "references/style-guide.md"],
    targetPath: skillFolder(target, name),
    clash,
  };
}

/** The skills a source holds: the three-skill repo, one named skill, or one skill named after the repo. */
function skillsOf(source: string, target: InstallTarget): SkillPreviewItem[] {
  const parts = source
    .replace(/^https:\/\/github\.com\//, "")
    .replace(/\/tree\/[^/]+/, "")
    .split("/")
    .filter((part) => part.length > 0);
  const repo = `${parts[0]}/${parts[1]}`;
  const repoItems: Record<string, SkillPreviewItem[]> = {
    "acme/agent-skills": [
      skillItem(target, "release-notes", "Write release notes from the git log.", "target"),
      skillItem(target, "code-review", "Review a diff for bugs before merge.", "otherScope"),
      skillItem(
        target,
        LONG_SKILL_NAME,
        "Walk the on-call engineer through a full regional failover drill, step by step, with checks after every step.",
      ),
    ],
  };
  const all = repoItems[repo] ?? [skillItem(target, parts[1] ?? "skill", `Skill from ${repo}.`)];
  const named = parts[2];
  if (named === undefined) return all;
  const one = all.find((item) => item.name === named);
  return [one ?? skillItem(target, named, `Skill ${named} from ${repo}.`)];
}

function packagePreview(
  source: string,
  target: InstallTarget,
  previewId: string,
  expiresAt: number,
): PackagePreview {
  const spec = source.slice("npm:".length);
  const at = spec.lastIndexOf("@");
  const name = at > 0 ? spec.slice(0, at) : spec;
  const hit = PACKAGE_CATALOG.find((result) => result.name === name);
  const version = at > 0 ? spec.slice(at + 1) : (hit?.version ?? "1.0.0");
  const postinstall = name === "pi-postinstall-demo";
  return {
    harness: "pi",
    kind: "package",
    previewId,
    source: `npm:${name}@${version}`,
    name,
    version,
    description: hit?.description ?? `The ${name} pi package.`,
    weeklyDownloads: hit?.weeklyDownloads ?? null,
    repositoryUrl: hit?.repositoryUrl ?? null,
    manifest: {
      extensions: ["./dist/extension.js"],
      skills: ["./skills"],
      prompts: ["./prompts"],
      ...(postinstall ? { themes: ["./themes/dusk.json"] } : {}),
    },
    dependencies: postinstall
      ? { "node-addon-api": "^8.3.0", "prebuild-install": "^7.1.2" }
      : { zod: "^4.0.0" },
    scripts: postinstall
      ? [
          { name: "build", command: "tsc -p .", lifecycle: false },
          { name: "postinstall", command: "node scripts/build-native.js", lifecycle: true },
          { name: "preinstall", command: "node scripts/check-toolchain.js", lifecycle: true },
        ]
      : [{ name: "build", command: "tsc -p .", lifecycle: false }],
    provides: { extensions: 1, skills: 1, prompts: 2, themes: postinstall ? 1 : 0 },
    target,
    targetPath:
      target.scope === "global"
        ? `${GLOBAL_ROOT}/settings.json`
        : `${PROJECT_ROOT}/.pi/settings.json`,
    expiresAt,
  };
}

/** 502 replies (`catalog_unavailable`, `install_failed`); `mockError` stops at 500. */
function badGateway(error: ApiError["error"]): MockErrorResponse {
  return HttpResponse.json(ApiErrorSchema.parse({ error }), { status: 502 });
}

function installedItems(preview: InstallPreview, request: InstallRequest): InstalledItem[] {
  const scope = preview.target.scope;
  if (preview.kind === "package") {
    return [{ kind: "package", name: preview.name, scope, path: preview.targetPath }];
  }
  return (request.picks ?? []).map((pick) => {
    const name = pick.rename ?? pick.name;
    return { kind: "skill", name, scope, path: skillFolder(preview.target, name) };
  });
}

export function installsAddHandlers(state: InstallsAddMockState): AnyHandler[] {
  let nextPreview = 1;
  return [
    mockContractRoute("searchSkillCatalog", async ({ query }) => {
      await delay(state.latencyMs);
      const q = query.q.toLowerCase();
      if (q === "down") {
        return badGateway({ code: "catalog_unavailable", message: "skills.sh did not answer." });
      }
      return { results: SKILL_CATALOG.filter((hit) => hit.id.toLowerCase().includes(q)) };
    }),
    mockContractRoute("searchPackageCatalog", async ({ query }) => {
      await delay(state.latencyMs);
      const q = query.q.toLowerCase();
      if (q === "down") {
        return badGateway({
          code: "catalog_unavailable",
          message: "The npm registry did not answer.",
        });
      }
      const results = PACKAGE_CATALOG.filter(
        (hit) => q === "" || `${hit.name} ${hit.description}`.toLowerCase().includes(q),
      );
      return { results, total: results.length };
    }),
    mockContractRoute("previewInstall", async ({ body }) => {
      await delay(state.latencyMs);
      const previewId = `preview-${nextPreview++}`;
      const expiresAt = state.now + PREVIEW_TTL_MS;
      const npm = body.source.startsWith("npm:");
      if (body.kind === "package" && !npm) {
        return mockError({
          status: 400,
          code: "bad_request",
          message: "A package source is npm:<name>[@<version>].",
        });
      }
      if (body.source.includes("missing")) {
        return mockError({
          status: 404,
          code: "not_found",
          message: `${body.source} was not found.`,
        });
      }
      const preview: InstallPreview =
        body.kind === "package"
          ? packagePreview(body.source, body.target, previewId, expiresAt)
          : {
              harness: "pi",
              kind: "skill",
              previewId,
              source: body.source,
              commit: PINNED_COMMIT,
              target: body.target,
              items: skillsOf(body.source, body.target),
              expiresAt,
            };
      state.previews.set(previewId, preview);
      return preview;
    }),
    mockContractRoute("install", async ({ body }) => {
      await delay(state.latencyMs);
      state.installs.push(body);
      const preview = state.previews.get(body.previewId);
      if (preview === undefined) {
        return mockError({
          status: 404,
          code: "not_found",
          message: "The preview expired. Preview the source again.",
        });
      }
      if (preview.target.scope === "global" && !body.globalConfirmed) {
        return mockError({
          status: 400,
          code: "bad_request",
          message: "A global install needs globalConfirmed.",
        });
      }
      if (preview.kind === "skill") {
        const picks = body.picks ?? [];
        if (picks.length === 0) {
          return mockError({
            status: 400,
            code: "bad_request",
            message: "Pick at least one skill.",
          });
        }
        const clash = picks.find(
          (pick) =>
            pick.rename === undefined &&
            preview.items.find((item) => item.name === pick.name)?.clash === "target",
        );
        if (clash !== undefined) {
          return mockError({
            status: 409,
            code: "conflict",
            message: `A skill named ${clash.name} is already installed here. Pick a new name.`,
          });
        }
      }
      state.previews.delete(body.previewId);
      if (preview.source.includes("broken")) {
        return badGateway({
          code: "install_failed",
          message: `Installing ${preview.source} failed. Nothing was changed.`,
          outputTail: BROKEN_OUTPUT_TAIL,
        });
      }
      const installed = installedItems(preview, body);
      if (preview.kind === "skill") {
        for (const [index, { name, scope, path }] of installed.entries()) {
          const picked = preview.items.find((item) => item.name === body.picks?.[index]?.name);
          state.onSkill?.({
            name,
            description: picked?.description ?? "",
            path: `${path}/SKILL.md`,
            scope,
            missing: false,
            installedBy: "canopy",
          });
        }
      }
      return {
        installed,
        toolsNeedRestart: preview.kind === "package" && preview.provides.extensions > 0,
      };
    }),
  ];
}
