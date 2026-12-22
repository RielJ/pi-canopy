/**
 * npm registry metadata for the package preview (install spec FR-5, FR-9, FR-13): parse the
 * pasted `npm:` source, read the version document from the registry, and turn it into the
 * preview's public fields. Counts of extensions, skills, prompts and themes come from the staged
 * tarball in `package-installer.ts`, because the registry document does not list files.
 */
import type { PackageScript } from "@pi-canopy/shared/installs/install";
import { z } from "zod";

export const NPM_REGISTRY_URL = "https://registry.npmjs.org";
export const NPM_DOWNLOADS_URL = "https://api.npmjs.org";

/** npm scripts that run on install (FR-9, FR-14). */
const LIFECYCLE_SCRIPTS = new Set(["preinstall", "install", "postinstall"]);

export type NpmSource = { readonly name: string; readonly version: string | undefined };

/** npm package name rules: lowercase, optional `@scope/`, url-safe characters. */
const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/;
const NPM_VERSION = /^[0-9A-Za-z.+~^<>=*|\s-]+$/;

/** `npm:<name>[@<version>]` (FR-7), or undefined for any other form. */
export function parseNpmSource(source: string): NpmSource | undefined {
  const match = /^npm:(@[^/@]+\/[^@]+|[^@]+)(?:@(.+))?$/.exec(source.trim());
  const name = match?.[1];
  if (name === undefined || !NPM_NAME.test(name)) return undefined;
  const version = match?.[2];
  if (version !== undefined && !NPM_VERSION.test(version)) return undefined;
  return { name, version };
}

/** FR-13: the pinned settings entry. */
export function pinnedSource({ name, version }: { name: string; version: string }): string {
  return `npm:${name}@${version}`;
}

const RepositorySchema = z.union([z.string(), z.object({ url: z.string() })]);

/** The fields of a registry version document (`/<name>/<version>`) the preview uses. */
export const PackageVersionDocSchema = z.object({
  name: z.string().min(1),
  version: z.string().min(1),
  description: z.string().optional(),
  repository: RepositorySchema.optional(),
  pi: z.record(z.string(), z.unknown()).optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
  scripts: z.record(z.string(), z.string()).optional(),
});
export type PackageVersionDoc = z.infer<typeof PackageVersionDocSchema>;

/** The registry path of a package name; a scoped name keeps its `@` and escapes the slash. */
function registryPath(name: string): string {
  return name.replace("/", "%2f");
}

export type FetchLike = (url: string) => Promise<Response>;

/** Thrown when the registry has no such package or version, or answers with garbage. */
export class RegistryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RegistryError";
  }
}

/** Reads `/<name>/<version>` (`latest` when version is undefined; a range resolves too). */
export async function fetchVersionDoc({
  fetch,
  registryUrl,
  name,
  version,
}: {
  fetch: FetchLike;
  registryUrl: string;
  name: string;
  version: string | undefined;
}): Promise<PackageVersionDoc> {
  const url = `${registryUrl.replace(/\/$/, "")}/${registryPath(name)}/${encodeURIComponent(version ?? "latest")}`;
  const response = await fetch(url);
  if (!response.ok) {
    throw new RegistryError(
      `npm registry: ${name}@${version ?? "latest"} → HTTP ${response.status}`,
    );
  }
  const parsed = PackageVersionDocSchema.safeParse(await response.json());
  if (!parsed.success) throw new RegistryError(`npm registry: unexpected document for ${name}`);
  return parsed.data;
}

const DownloadsSchema = z.object({ downloads: z.number().int().nonnegative() });

/** Last week's downloads, or null when the downloads API fails (it never blocks a preview). */
export async function fetchWeeklyDownloads({
  fetch,
  downloadsUrl,
  name,
}: {
  fetch: FetchLike;
  downloadsUrl: string;
  name: string;
}): Promise<number | null> {
  try {
    const response = await fetch(
      `${downloadsUrl.replace(/\/$/, "")}/downloads/point/last-week/${name}`,
    );
    if (!response.ok) return null;
    const parsed = DownloadsSchema.safeParse(await response.json());
    return parsed.success ? parsed.data.downloads : null;
  } catch {
    return null;
  }
}

/**
 * A browsable https URL for the `repository` field, or null. Handles `git+https://…/x.git`,
 * `git://`, `git@github.com:o/r.git`, `github:o/r` and the bare `o/r` GitHub shorthand.
 */
export function repositoryUrl(repository: PackageVersionDoc["repository"]): string | null {
  if (repository === undefined) return null;
  const raw = (typeof repository === "string" ? repository : repository.url).trim();
  const shorthand = /^(?:github:)?([\w.-]+\/[\w.-]+)$/.exec(raw);
  let url = shorthand?.[1] === undefined ? raw : `https://github.com/${shorthand[1]}`;
  url = url
    .replace(/^git\+/, "")
    .replace(/^git:\/\//, "https://")
    .replace(/^git@([^:]+):/, "https://$1/")
    .replace(/^ssh:\/\/git@/, "https://")
    .replace(/\.git$/, "");
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
}

/** FR-9: every script, with the install-time ones flagged. */
export function packageScripts(scripts: PackageVersionDoc["scripts"]): PackageScript[] {
  return Object.entries(scripts ?? {}).map(([name, command]) => ({
    name,
    command,
    lifecycle: LIFECYCLE_SCRIPTS.has(name),
  }));
}

/** The part of a version an update diff compares (FR-26, W5.3). */
export function updateDiffDoc(doc: PackageVersionDoc): string {
  return `${JSON.stringify(
    {
      version: doc.version,
      pi: doc.pi ?? null,
      dependencies: doc.dependencies ?? {},
      scripts: doc.scripts ?? {},
    },
    null,
    2,
  )}\n`;
}
