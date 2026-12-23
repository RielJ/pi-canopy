import { CONTRACT_IMAGE_BODY_ROUTES, contractRoutes } from "@pi-canopy/shared/routes";
import { MAX_SEND_MESSAGE_BODY_BYTES } from "@pi-canopy/shared/threads/image-attachment";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import type { Logger } from "pino";
import { AUTH_BASE_PATH, type CanopyAuth } from "@/features/auth/create-auth";
import { localOnly } from "@/features/auth/pin/pin-plugin";
import { requireSession } from "@/features/auth/session";
import type { NetworkConfig } from "./config";
import { apiErrorResponse, handleApiError } from "./errors";
import type { ApiEnv } from "./feature";
import { registerNotBuilt } from "./register-route";
import { version } from "./version";
import { BOOT_HEADER, BOOT_ID, mountWebApp } from "./web-app";

/** Body limit for every `/api` route except the ones that take images. */
export const DEFAULT_API_BODY_BYTES = 64 * 1024;

/** Method and path of each route that takes images, from the shared route table. */
const IMAGE_BODY_MATCHERS = CONTRACT_IMAGE_BODY_ROUTES.map((name) => {
  const route = contractRoutes[name];
  const path = new RegExp(`^/api${route.path.replace(/:[A-Za-z]+/g, "[^/]+")}$`);
  return { method: route.method, path };
});

function takesImages({ method, path }: { method: string; path: string }): boolean {
  return IMAGE_BODY_MATCHERS.some((m) => m.method === method && m.path.test(path));
}

function tooLarge(): Response {
  return apiErrorResponse({ status: 413, code: "bad_request", message: "Request body too large" });
}

const imageBodyLimit = bodyLimit({ maxSize: MAX_SEND_MESSAGE_BODY_BYTES, onError: tooLarge });
const defaultLimit = bodyLimit({ maxSize: DEFAULT_API_BODY_BYTES, onError: tooLarge });

/** Rejects a Host header that names none of the allowed hosts. */
function hostCheck(network: NetworkConfig) {
  const allowed = new Set(network.allowedHosts);
  return createMiddleware(async (c, next) => {
    // @hono/node-server builds the URL from the Host header.
    const host = new URL(c.req.url).hostname;
    if (!allowed.has(host)) {
      return apiErrorResponse({ status: 403, code: "bad_request", message: "Host not allowed" });
    }
    await next();
  });
}

const READ_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Refuses a change that a page of another origin asks for. A preview runs code an agent wrote on
 * another port of this host, which browsers count as the same site, so they send the session cookie
 * along. A request without `Origin` does not come from a page: the CLI, curl. The origin the request
 * was sent to is this app's own, also on `port: 0`, where `trustedOrigins` cannot name the port.
 */
function originCheck(network: NetworkConfig) {
  const trusted = new Set(network.trustedOrigins);
  return createMiddleware(async (c, next) => {
    const origin = c.req.header("origin");
    const allowed =
      READ_METHODS.has(c.req.method) ||
      origin === undefined ||
      trusted.has(origin) ||
      origin === new URL(c.req.url).origin;
    if (!allowed) {
      return apiErrorResponse({ status: 403, code: "bad_request", message: "Origin not allowed" });
    }
    await next();
  });
}

export async function createApp({
  auth,
  network,
  log,
  webDistDir,
  switchesOnPageLoad,
  mountRoutes,
}: {
  auth: CanopyAuth;
  network: NetworkConfig;
  log: Logger;
  /** The web build output; see {@link mountWebApp}. */
  webDistDir: string;
  /** See `ServerFeature.switchesOnPageLoad`. */
  switchesOnPageLoad: () => Promise<boolean>;
  /** Adds feature routes to the session-checked `/api` router. Awaited before the app is built. */
  mountRoutes: (api: Hono<ApiEnv>) => void | Promise<void>;
}): Promise<Hono> {
  const app = new Hono();
  app.onError(handleApiError({ log }));
  app.use(hostCheck(network));

  app.get("/healthz", (c) => c.json({ ok: true, version }, 200, { [BOOT_HEADER]: BOOT_ID }));

  app.use("/api/*", originCheck(network));
  app.use("/api/*", (c, next) =>
    takesImages({ method: c.req.method, path: c.req.path })
      ? imageBodyLimit(c, next)
      : defaultLimit(c, next),
  );
  app.use(`${AUTH_BASE_PATH}/pin/*`, localOnly);
  // better-auth's Hono integration: hand the raw Request to `auth.handler`.
  app.on(["GET", "POST"], `${AUTH_BASE_PATH}/*`, (c) => auth.handler(c.req.raw));

  const api = new Hono<ApiEnv>();
  api.use(
    requireSession({
      auth,
      onUnauthorized: () =>
        apiErrorResponse({ status: 401, code: "unauthorized", message: "Sign-in required" }),
    }),
  );
  await mountRoutes(api);
  // After the built routes, before the 404: an unbuilt route answers 501, never a 404 (HP-4).
  registerNotBuilt(api);
  // Last, so it only catches what no feature matched. (A mounted app's `notFound` is never called.)
  api.all("*", () =>
    apiErrorResponse({ status: 404, code: "not_found", message: "No such route" }),
  );
  app.route("/api", api);

  mountWebApp({ app, distDir: webDistDir, log, switchesOnPageLoad });

  return app;
}
