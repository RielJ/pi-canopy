/**
 * Catalog search routes (install spec FR-1–FR-4): `GET /catalog/skills` proxies skills.sh and
 * `GET /catalog/packages` searches the npm registry for `keywords:pi-package`. The browser never
 * calls either upstream. Upstream failures and envelopes that do not parse answer 502
 * `catalog_unavailable` (§7).
 */
import { contractRoutes } from "@pi-canopy/shared/routes";
import { ApiRouteError } from "@/app/errors";
import type { ApiEnv, ServerFeature } from "@/app/feature";
import { registerRoute } from "@/app/register-route";
import { createPackageSearch } from "./npm";
import { createSkillSearch } from "./skills-sh";
import { CatalogError } from "./upstream";

export type CatalogsFeatureOptions = {
  /** Default `globalThis.fetch`; tests pass a fake. */
  readonly fetch?: typeof globalThis.fetch;
  /** Clock for the skill search cache. Default `Date.now`. */
  readonly now?: () => number;
};

function unavailable(error: CatalogError): ApiRouteError {
  return new ApiRouteError({ status: 502, code: "catalog_unavailable", message: error.message });
}

export function createCatalogsFeature(options: CatalogsFeatureOptions = {}): ServerFeature {
  const fetch = options.fetch ?? globalThis.fetch;
  const now = options.now ?? Date.now;
  const searchSkills = createSkillSearch({ fetch, now });
  const searchPackages = createPackageSearch({ fetch });

  return {
    name: "catalogs",
    routes({ api, log }) {
      // FR-1: a query under 2 characters fails the route's query schema, before any outbound call.
      registerRoute<typeof contractRoutes.searchSkillCatalog, ApiEnv>(
        api,
        contractRoutes.searchSkillCatalog,
        async ({ query }) => {
          try {
            return { results: await searchSkills(query.q) };
          } catch (error) {
            if (!(error instanceof CatalogError)) throw error;
            log.warn({ err: error, q: query.q }, "skill catalog search failed");
            throw unavailable(error);
          }
        },
      );

      registerRoute<typeof contractRoutes.searchPackageCatalog, ApiEnv>(
        api,
        contractRoutes.searchPackageCatalog,
        async ({ query }) => {
          try {
            return await searchPackages(query);
          } catch (error) {
            if (!(error instanceof CatalogError)) throw error;
            log.warn({ err: error, ...query }, "package catalog search failed");
            throw unavailable(error);
          }
        },
      );
    },
  };
}
