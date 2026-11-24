/**
 * npm registry search for pi packages (install spec FR-4). Parsed leniently: the envelope must
 * hold `objects` and `total`; an item without a package name and version is dropped; every other
 * field falls back to null.
 *
 * Sample (2026-11-24, `npm-search.sample.json`): `{ objects: [{ downloads: { monthly, weekly },
 * dependents, updated, searchScore, package: { name, version, description, keywords, publisher:
 * { username, … }, links: { homepage, repository, bugs, npm }, … }, score, flags }], total, time }`.
 */
import {
  type PackageSearchResult,
  type SearchPackagesResponse,
} from "@pi-canopy/shared/installs/install";
import { z } from "zod";
import { CatalogError, fetchCatalogJson } from "./upstream";

export const NPM_SEARCH_URL = "https://registry.npmjs.org/-/v1/search";
export const PI_PACKAGE_KEYWORD = "keywords:pi-package";
/**
 * npm search has no sort by downloads, so each page asks for this many hits and sorts the page by
 * weekly downloads. The order holds inside one page only; `from` pages through npm's own order.
 */
export const NPM_SEARCH_PAGE_SIZE = 50;

const EnvelopeSchema = z.object({
  objects: z.array(z.unknown()),
  total: z.number().int().nonnegative(),
});

/** A field that is wrong or missing becomes null instead of dropping the item. */
const orNull = <T extends z.ZodType>(schema: T) => schema.nullable().catch(null);

const ItemSchema = z.object({
  package: z.object({
    name: z.string().min(1),
    version: z.string().min(1),
    description: z.string().catch(""),
    links: z
      .object({ npm: orNull(z.string()), repository: orNull(z.string()) })
      .partial()
      .catch({}),
    publisher: z
      .object({ username: orNull(z.string()) })
      .partial()
      .catch({}),
  }),
  downloads: z
    .object({ weekly: orNull(z.number().int().nonnegative()) })
    .partial()
    .catch({}),
});

/** Only http(s) links reach the browser. `git+https://host/repo.git` becomes `https://host/repo`. */
function webUrl(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.replace(/^git\+/, "").replace(/\.git$/, "");
  if (!URL.canParse(trimmed)) return null;
  const url = new URL(trimmed);
  return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
}

function toResult(item: z.infer<typeof ItemSchema>): PackageSearchResult {
  const { package: pkg, downloads } = item;
  return {
    name: pkg.name,
    version: pkg.version,
    description: pkg.description,
    weeklyDownloads: downloads.weekly ?? null,
    npmUrl: webUrl(pkg.links.npm),
    repositoryUrl: webUrl(pkg.links.repository),
    publisher: pkg.publisher.username ?? null,
  };
}

/** Most weekly downloads first; unknown downloads last. `toSorted` is stable for ties. */
function byWeeklyDownloads(a: PackageSearchResult, b: PackageSearchResult): number {
  return (b.weeklyDownloads ?? -1) - (a.weeklyDownloads ?? -1);
}

/** The parsed page sorted by weekly downloads, or a {@link CatalogError} for a wrong envelope. */
export function parsePackageSearch(body: unknown): SearchPackagesResponse {
  const envelope = EnvelopeSchema.safeParse(body);
  if (!envelope.success) {
    throw new CatalogError("the npm registry sent a response that does not parse");
  }
  const results = envelope.data.objects.flatMap((raw) => {
    const item = ItemSchema.safeParse(raw);
    return item.success ? [toResult(item.data)] : [];
  });
  return { results: results.toSorted(byWeeklyDownloads), total: envelope.data.total };
}

/** `keywords:pi-package` plus the user's text; an empty `q` sends the keyword alone. */
export function packageSearchUrl({ q, from }: { q: string; from: number }): URL {
  const url = new URL(NPM_SEARCH_URL);
  url.searchParams.set("text", q === "" ? PI_PACKAGE_KEYWORD : `${PI_PACKAGE_KEYWORD} ${q}`);
  url.searchParams.set("size", String(NPM_SEARCH_PAGE_SIZE));
  url.searchParams.set("from", String(from));
  return url;
}

export function createPackageSearch({
  fetch,
}: {
  fetch: typeof globalThis.fetch;
}): (query: { q: string; from: number }) => Promise<SearchPackagesResponse> {
  return async (query) =>
    parsePackageSearch(
      await fetchCatalogJson({ fetch, url: packageSearchUrl(query), upstream: "the npm registry" }),
    );
}
