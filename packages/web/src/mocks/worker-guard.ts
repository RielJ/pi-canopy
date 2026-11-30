/**
 * Keeps the public demo's mock worker in charge of the page.
 *
 * canopy.rielj.xyz served the demo at `/` before it moved to `/demo/`, so a returning browser can
 * still hold a mock worker registered at the root scope. If the page is not controlled by the
 * demo's own worker, its `/api` calls reach the docs site and fail with 404.
 */

type Registration = { scope: string; scriptURL: string | undefined };

/** Mock workers other than ours. Unregistering them leaves unrelated service workers alone. */
export function staleMockWorkers<R extends Registration>(
  registrations: readonly R[],
  workerURL: string,
): R[] {
  return registrations.filter(
    (r) =>
      r.scriptURL !== undefined &&
      r.scriptURL !== workerURL &&
      r.scriptURL.endsWith("/mockServiceWorker.js"),
  );
}

/** Reload once when, after `start()`, the page is still controlled by no worker or another one. */
export function needsReload(args: {
  controllerURL: string | undefined;
  workerURL: string;
  reloadedOnce: boolean;
}): boolean {
  return !args.reloadedOnce && args.controllerURL !== args.workerURL;
}

const RELOAD_FLAG = "pi-canopy-demo-worker-reload";

/** Removes stale mock workers. Call before `setupWorker().start()`. */
export async function removeStaleMockWorkers(workerURL: string): Promise<void> {
  const registrations = await navigator.serviceWorker.getRegistrations();
  const withURL = registrations.map((registration) => ({
    registration,
    scope: registration.scope,
    scriptURL: (registration.active ?? registration.waiting ?? registration.installing)?.scriptURL,
  }));
  await Promise.all(staleMockWorkers(withURL, workerURL).map((r) => r.registration.unregister()));
}

/**
 * After `start()`: reload once if our worker does not control the page. Returns true when a
 * reload is under way, so the caller skips rendering.
 */
export function reloadIfUncontrolled(workerURL: string): boolean {
  const reloadedOnce = sessionStorage.getItem(RELOAD_FLAG) === "1";
  const controllerURL = navigator.serviceWorker.controller?.scriptURL;
  if (!needsReload({ controllerURL, workerURL, reloadedOnce })) {
    sessionStorage.removeItem(RELOAD_FLAG);
    return false;
  }
  sessionStorage.setItem(RELOAD_FLAG, "1");
  window.location.reload();
  return true;
}
