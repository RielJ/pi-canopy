/**
 * Catalog search routes (install spec FR-1–FR-4): `GET /catalog/skills` proxies skills.sh and
 * `GET /catalog/packages` searches the npm registry for `keywords:pi-package`. The browser never
 * calls either upstream. Upstream failures and envelopes that do not parse answer 502
 * `catalog_unavailable` (§7).
 */
import { zValidator } from "@hono/zod-validator";
import { apiRoutes } from "@pi-canopy/shared/api/endpoints";
import type {
  SearchPackagesResponse,
  SearchSkillsResponse,
} from "@pi-canopy/shared/installs/install";
import { apiErrorResponse, badRequest } from "@/app/errors";
import type { ServerFeature } from "@/app/feature";
import { createPackageSearch } from "./npm";
import { createSkillSearch } from "./skills-sh";
import { CatalogError } from "./upstream";

export type CatalogsFeatureOptions = {
  /** Default `globalThis.fetch`; tests pass a fake. */
  readonly fetch?: typeof globalThis.fetch;
  /** Clock for the skill search cache. Default `Date.now`. */
  readonly now?: () => number;
};

function unavailable(error: CatalogError): Response {
  return apiErrorResponse({ status: 502, code: "catalog_unavailable", message: error.message });
}

export function createCatalogsFeature(options: CatalogsFeatureOptions = {}): ServerFeature {
  const fetch = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const searchSkills = createSkillSearch({ fetch, now });
  const searchPackages = createPackageSearch({ fetch });

  return {
    name: "catalogs",
    routes({ api, log }) {
      const skills = apiRoutes.searchSkillCatalog;
      api.get(
        skills.path,
        // FR-1: a query under 2 characters fails here, before any outbound call.
        zValidator("query", skills.query, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const { q } = c.req.valid("query");
          try {
            const results = await searchSkills(q);
            return c.json({ results } satisfies SearchSkillsResponse);
          } catch (error) {
            if (!(error instanceof CatalogError)) throw error;
            log.warn({ err: error, q }, "skill catalog search failed");
            return unavailable(error);
          }
        },
      );

      const packages = apiRoutes.searchPackageCatalog;
      api.get(
        packages.path,
        zValidator("query", packages.query, (result) =>
          result.success ? undefined : badRequest(result.error),
        ),
        async (c) => {
          const query = c.req.valid("query");
          try {
            return c.json((await searchPackages(query)) satisfies SearchPackagesResponse);
          } catch (error) {
            if (!(error instanceof CatalogError)) throw error;
            log.warn({ err: error, ...query }, "package catalog search failed");
            return unavailable(error);
          }
        },
      );
    },
  };
}
