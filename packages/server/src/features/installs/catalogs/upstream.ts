/**
 * Outbound JSON GET for the catalog searches (install spec FR-1, FR-4). Every failure (network,
 * timeout, non-2xx, body that is not JSON) becomes a {@link CatalogError}, which the routes answer
 * with 502 `catalog_unavailable` (§7: the dialog shows it inline).
 */

/** Outbound timeout for skills.sh and the npm registry. */
export const CATALOG_TIMEOUT_MS = 10_000;
export const CATALOG_USER_AGENT = "pi-canopy";

export class CatalogError extends Error {
  override readonly name = "CatalogError";
}

export async function fetchCatalogJson({
  fetch,
  url,
  upstream,
}: {
  fetch: typeof globalThis.fetch;
  url: URL;
  /** Names the catalog in the error message, e.g. `skills.sh`. */
  upstream: string;
}): Promise<unknown> {
  let response: Response;
  try {
    response = await fetch(url, {
      headers: { accept: "application/json", "user-agent": CATALOG_USER_AGENT },
      signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
    });
  } catch (error) {
    throw new CatalogError(`${upstream} did not answer`, { cause: error });
  }
  if (!response.ok) {
    throw new CatalogError(`${upstream} answered HTTP ${response.status}`);
  }
  try {
    return await response.json();
  } catch (error) {
    throw new CatalogError(`${upstream} sent a response that is not JSON`, { cause: error });
  }
}
