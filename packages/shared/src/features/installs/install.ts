import { z } from "zod";
import { RequestIdSchema } from "../api/request-id";
import { AbsolutePathSchema, LiveThreadRefSchema, ProjectIdSchema } from "../projects/project";
import { SkillNameSchema } from "../threads/picks";

/**
 * Install, update and uninstall of skills and pi packages from Settings
 * (`.pi/plans/skills-packages-install-spec.md`, FR-1–FR-34).
 */

/** Where an install lands: the project's `.pi` (default) or the user's `~/.pi/agent` (W4). */
export const InstallScopeSchema = z.enum(["global", "project"]);
export type InstallScope = z.infer<typeof InstallScopeSchema>;

export const InstallKindSchema = z.enum(["skill", "package"]);
export type InstallKind = z.infer<typeof InstallKindSchema>;

/**
 * FR-24: `canopy` items carry an install record (`.canopy-install.json` for a skill,
 * `canopy-installs.json` for a package) and get Update and Uninstall. `local` items are never
 * changed by pi-canopy.
 */
export const InstalledBySchema = z.enum(["canopy", "local"]);
export type InstalledBy = z.infer<typeof InstalledBySchema>;

/** The scope folder an install, update or uninstall acts on. A project scope names its project. */
export const InstallTargetSchema = z.discriminatedUnion("scope", [
  z.object({ scope: z.literal("global") }),
  z.object({ scope: z.literal("project"), projectId: ProjectIdSchema }),
]);
export type InstallTarget = z.infer<typeof InstallTargetSchema>;

// ---- search (FR-1–FR-6) ----

/** FR-1: shorter queries are refused with 400 before any outbound call. */
export const SKILL_SEARCH_MIN_LENGTH = 2;
const SearchText = z.string().trim().max(200);

export const SearchSkillsQuerySchema = z.object({
  q: SearchText.min(SKILL_SEARCH_MIN_LENGTH),
});
export type SearchSkillsQuery = z.infer<typeof SearchSkillsQuerySchema>;

/** One skills.sh hit. `source` is `owner/repo`; `id` is `owner/repo/skill`. Untrusted text. */
export const SkillSearchResultSchema = z.object({
  id: z.string().min(1),
  source: z.string().min(1),
  skillId: z.string().min(1),
  name: z.string().min(1),
  installs: z.number().int().nonnegative(),
});
export type SkillSearchResult = z.infer<typeof SkillSearchResultSchema>;

export const SearchSkillsResponseSchema = z.object({ results: z.array(SkillSearchResultSchema) });
export type SearchSkillsResponse = z.infer<typeof SearchSkillsResponseSchema>;

/** FR-4: an empty `q` lists the most downloaded `pi-package` results. */
export const SearchPackagesQuerySchema = z.object({
  q: SearchText.default(""),
  from: z.coerce.number().int().nonnegative().default(0),
});
export type SearchPackagesQuery = z.infer<typeof SearchPackagesQuerySchema>;

/** One npm `keywords:pi-package` hit. Untrusted text. `weeklyDownloads` is null when npm omits it. */
export const PackageSearchResultSchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  description: z.string(),
  weeklyDownloads: z.number().int().nonnegative().nullable(),
  npmUrl: z.url().nullable(),
  repositoryUrl: z.url().nullable(),
  publisher: z.string().nullable(),
});
export type PackageSearchResult = z.infer<typeof PackageSearchResultSchema>;

export const SearchPackagesResponseSchema = z.object({
  results: z.array(PackageSearchResultSchema),
  total: z.number().int().nonnegative(),
});
export type SearchPackagesResponse = z.infer<typeof SearchPackagesResponseSchema>;

// ---- preview (FR-7–FR-10, FR-17, FR-18) ----

/**
 * FR-7: `owner/repo`, `owner/repo/skill`, `https://github.com/owner/repo[/tree/<ref>/<path>]`, or
 * `npm:<name>[@<version>]`. The server parses the form; anything else is 400 naming these forms.
 */
export const InstallSourceSchema = z.string().trim().min(1).max(500);

export const PreviewInstallRequestSchema = z.object({
  requestId: RequestIdSchema,
  kind: InstallKindSchema,
  source: InstallSourceSchema,
  target: InstallTargetSchema,
});
export type PreviewInstallRequest = z.infer<typeof PreviewInstallRequestSchema>;

/**
 * FR-17: `target` — a skill with this name is already in the target folder (install refused unless
 * renamed); `otherScope` — the name exists in the other scope (install proceeds; a project skill
 * shadows a global one).
 */
export const SkillClashSchema = z.enum(["none", "target", "otherScope"]);
export type SkillClash = z.infer<typeof SkillClashSchema>;

/** One skill found in a staged source (FR-8). `files` are paths relative to the skill folder. */
export const SkillPreviewItemSchema = z.object({
  name: SkillNameSchema,
  description: z.string(),
  skillMd: z.string(),
  files: z.array(z.string()),
  /** FR-10: where it lands under the chosen scope. */
  targetPath: AbsolutePathSchema,
  clash: SkillClashSchema,
});
export type SkillPreviewItem = z.infer<typeof SkillPreviewItemSchema>;

export const PreviewIdSchema = z.string().min(1);

export const SkillPreviewSchema = z.object({
  kind: z.literal("skill"),
  previewId: PreviewIdSchema,
  source: z.string(),
  /** The resolved git commit that will be installed (pinned). */
  commit: z.string().min(1),
  target: InstallTargetSchema,
  /** FR-18: every skill the source holds; the user picks a subset. Never empty. */
  items: z.array(SkillPreviewItemSchema).min(1),
  /** Epoch ms; staged previews expire after 15 minutes. */
  expiresAt: z.number().int(),
});
export type SkillPreview = z.infer<typeof SkillPreviewSchema>;

/** FR-9: an npm `scripts` entry; `lifecycle` flags `preinstall`, `install` and `postinstall`. */
export const PackageScriptSchema = z.object({
  name: z.string(),
  command: z.string(),
  lifecycle: z.boolean(),
});
export type PackageScript = z.infer<typeof PackageScriptSchema>;

/** What a package contains, per pi resource type. Prompts and themes are used by the pi CLI only. */
export const PackageProvidesSchema = z.object({
  extensions: z.number().int().nonnegative(),
  skills: z.number().int().nonnegative(),
  prompts: z.number().int().nonnegative(),
  themes: z.number().int().nonnegative(),
});
export type PackageProvides = z.infer<typeof PackageProvidesSchema>;

export const PackagePreviewSchema = z.object({
  kind: z.literal("package"),
  previewId: PreviewIdSchema,
  /** FR-13: the pinned source that goes into pi's settings, e.g. `npm:pi-foo@1.2.3`. */
  source: z.string().min(1),
  name: z.string().min(1),
  version: z.string().min(1),
  description: z.string(),
  weeklyDownloads: z.number().int().nonnegative().nullable(),
  repositoryUrl: z.url().nullable(),
  /** The package's `pi` field as published, shown as JSON. Null when absent. */
  manifest: z.record(z.string(), z.unknown()).nullable(),
  dependencies: z.record(z.string(), z.string()),
  scripts: z.array(PackageScriptSchema),
  provides: PackageProvidesSchema,
  target: InstallTargetSchema,
  /** FR-10: the settings file pi will write for the chosen scope. */
  targetPath: AbsolutePathSchema,
  expiresAt: z.number().int(),
});
export type PackagePreview = z.infer<typeof PackagePreviewSchema>;

export const InstallPreviewSchema = z.discriminatedUnion("kind", [
  SkillPreviewSchema,
  PackagePreviewSchema,
]);
export type InstallPreview = z.infer<typeof InstallPreviewSchema>;

// ---- install (FR-11–FR-23, FR-30) ----

/** FR-17, FR-18: one picked skill, optionally under a new name. */
export const SkillPickSchema = z.object({
  name: SkillNameSchema,
  rename: SkillNameSchema.optional(),
});
export type SkillPick = z.infer<typeof SkillPickSchema>;

/**
 * Install from a staged preview. `picks` is required for a skill preview and ignored for a
 * package. A global target is refused with 400 unless `globalConfirmed` is true (W4).
 */
export const InstallRequestSchema = z.object({
  requestId: RequestIdSchema,
  previewId: PreviewIdSchema,
  picks: z.array(SkillPickSchema).min(1).optional(),
  /** FR-14: npm lifecycle scripts run only when true. */
  scriptsAllowed: z.boolean().default(false),
  globalConfirmed: z.boolean().default(false),
});
export type InstallRequest = z.infer<typeof InstallRequestSchema>;

/** One installed item: a skill by its (possibly renamed) name, or a package by its package name. */
export const InstalledItemSchema = z.object({
  kind: InstallKindSchema,
  name: z.string().min(1),
  scope: InstallScopeSchema,
  path: AbsolutePathSchema,
});
export type InstalledItem = z.infer<typeof InstalledItemSchema>;

export const InstallResponseSchema = z.object({
  installed: z.array(InstalledItemSchema),
  /** The installed package registers tools the running server has not loaded (W3.6). */
  toolsNeedRestart: z.boolean(),
});
export type InstallResponse = z.infer<typeof InstallResponseSchema>;

/** FR-31: an install failure (`install_failed`) carries at most this many output lines. */
export const INSTALL_OUTPUT_TAIL_MAX = 40;

// ---- updates (FR-25, FR-26) ----

/**
 * Identifies a canopy-installed item: a skill by name, a package by its source without version
 * (`npm:pi-foo`, or the git URL).
 */
export const InstallRefSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("skill"), name: SkillNameSchema }),
  z.object({ kind: z.literal("package"), source: z.string().min(1) }),
]);
export type InstallRef = z.infer<typeof InstallRefSchema>;

export const CheckUpdatesRequestSchema = z.object({
  requestId: RequestIdSchema,
  kind: InstallKindSchema,
  target: InstallTargetSchema,
});
export type CheckUpdatesRequest = z.infer<typeof CheckUpdatesRequestSchema>;

/** `current` and `latest` are commits for skills and versions for packages. */
export const AvailableUpdateSchema = z.object({
  ref: InstallRefSchema,
  current: z.string(),
  latest: z.string(),
});
export type AvailableUpdate = z.infer<typeof AvailableUpdateSchema>;

export const CheckUpdatesResponseSchema = z.object({
  updates: z.array(AvailableUpdateSchema),
  /** Items whose check failed (network, repo gone), with the reason. */
  failed: z.array(z.object({ ref: InstallRefSchema, message: z.string() })),
});
export type CheckUpdatesResponse = z.infer<typeof CheckUpdatesResponseSchema>;

export const PreviewUpdateRequestSchema = z.object({
  requestId: RequestIdSchema,
  ref: InstallRefSchema,
  target: InstallTargetSchema,
});
export type PreviewUpdateRequest = z.infer<typeof PreviewUpdateRequestSchema>;

/**
 * FR-26: the change an update makes, staged already. `diff` is a unified diff: of `SKILL.md` for a
 * skill; of the manifest, dependencies and scripts (as JSON) for a package.
 */
export const UpdatePreviewSchema = z.object({
  previewId: PreviewIdSchema,
  ref: InstallRefSchema,
  target: InstallTargetSchema,
  from: z.string(),
  to: z.string(),
  diff: z.string(),
  expiresAt: z.number().int(),
});
export type UpdatePreview = z.infer<typeof UpdatePreviewSchema>;

/** Apply a staged update. The item's switch keeps its state. Global needs `globalConfirmed`. */
export const ApplyUpdateRequestSchema = z.object({
  requestId: RequestIdSchema,
  previewId: PreviewIdSchema,
  scriptsAllowed: z.boolean().default(false),
  globalConfirmed: z.boolean().default(false),
});
export type ApplyUpdateRequest = z.infer<typeof ApplyUpdateRequestSchema>;

// ---- uninstall (FR-27, FR-28) ----

/** Refused with 409 `conflict` for an item without a canopy record (FR-24). */
export const UninstallRequestSchema = z.object({
  requestId: RequestIdSchema,
  ref: InstallRefSchema,
  target: InstallTargetSchema,
});
export type UninstallRequest = z.infer<typeof UninstallRequestSchema>;

export const UninstallResponseSchema = z.object({ toolsNeedRestart: z.boolean() });
export type UninstallResponse = z.infer<typeof UninstallResponseSchema>;

// ---- restart (FR-29, W7) ----

/** The process exit code the `just` recipes treat as "start me again". */
export const RESTART_EXIT_CODE = 75;

/** GET: what the restart dialog lists (W7.2). */
export const RestartStatusResponseSchema = z.object({
  runningThreads: z.array(LiveThreadRefSchema),
  /** False when the server was not started by a recipe that relaunches it. */
  supervised: z.boolean(),
});
export type RestartStatusResponse = z.infer<typeof RestartStatusResponseSchema>;

export const RestartRequestSchema = z.object({ requestId: RequestIdSchema });
export type RestartRequest = z.infer<typeof RestartRequestSchema>;
