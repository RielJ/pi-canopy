/**
 * skills.sh search (install spec FR-1–FR-3). The endpoint is undocumented: the envelope must hold
 * a `skills` array, and items that do not parse are dropped rather than failing the search.
 *
 * Sample (2026-11-24, `skills-sh-search.sample.json`): `{ query, searchType, searchVersion,
 * skills: [{ id, source, skillId, name, installs }], count, duration_ms, … }`.
 */
import {
  type SkillSearchResult,
  SkillSearchResultSchema,
} from "@pi-canopy/shared/installs/install";
import { z } from "zod";
import { CatalogError, fetchCatalogJson } from "./upstream";

export const SKILLS_SH_SEARCH_URL = "https://skills.sh/api/search";
/** FR-3: one query's results are reused for this long. */
export const SKILL_SEARCH_TTL_MS = 60_000;
/** Bounds the cache; the oldest entry goes first. */
const SKILL_SEARCH_CACHE_MAX = 200;

const EnvelopeSchema = z.object({ skills: z.array(z.unknown()) });

/** The parsed hits, or a {@link CatalogError} when the envelope is wrong. */
export function parseSkillSearch(body: unknown): SkillSearchResult[] {
  const envelope = EnvelopeSchema.safeParse(body);
  if (!envelope.success) {
    throw new CatalogError("skills.sh sent a response that does not parse");
  }
  return envelope.data.skills.flatMap((item) => {
    const parsed = SkillSearchResultSchema.safeParse(item);
    return parsed.success ? [parsed.data] : [];
  });
}

type CacheEntry = { readonly at: number; readonly results: SkillSearchResult[] };

/**
 * Searches skills.sh with an in-memory cache per query (FR-3). Failures are not cached. A `Map`
 * keeps insertion order, so evicting the first key drops the oldest entry; a 60 s TTL over at most
 * {@link SKILL_SEARCH_CACHE_MAX} keys needs no cache library.
 */
export function createSkillSearch({
  fetch,
  now,
}: {
  fetch: typeof globalThis.fetch;
  now: () => number;
}): (q: string) => Promise<SkillSearchResult[]> {
  const cache = new Map<string, CacheEntry>();
  return async (q) => {
    const hit = cache.get(q);
    if (hit !== undefined && now() - hit.at < SKILL_SEARCH_TTL_MS) return hit.results;
    cache.delete(q);
    const url = new URL(SKILLS_SH_SEARCH_URL);
    url.searchParams.set("q", q);
    const results = parseSkillSearch(await fetchCatalogJson({ fetch, url, upstream: "skills.sh" }));
    cache.set(q, { at: now(), results });
    if (cache.size > SKILL_SEARCH_CACHE_MAX) {
      const oldest = cache.keys().next();
      if (oldest.done !== true) cache.delete(oldest.value);
    }
    return results;
  };
}
