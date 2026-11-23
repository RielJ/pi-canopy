/**
 * The HTTP app. Order matters:
 * 1. Host check on every request (DNS-rebinding guard, spec §8).
 * 2. `/healthz`: public.
 * 3. `/api/*`: body limit, then better-auth's own routes under `/api/auth/*` (public: pairing),
 *    then a session check, then the feature routes.
 * 4. Every other GET: the built web app, with an SPA fallback to `index.html` ({@link mountWebApp}).
 */
import { apiRoutes, MAX_SEND_MESSAGE_BODY_BYTES } from "@pi-canopy/shared";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import type { Logger } from "pino";
import { AUTH_BASE_PATH, type CanopyAuth, requireSession } from "@/features/auth";
import type { NetworkConfig } from "./config";
import { apiErrorResponse, handleApiError } from "./errors";
import type { ApiEnv } from "./feature";
import { version } from "./version";
import { mountWebApp } from "./web-app";

/** Body limit for every `/api` route except send-message. */
export const DEFAULT_API_BODY_BYTES = 64 * 1024;

/** `/api/threads/:id/messages`, from the shared route table so the two cannot drift. */
const SEND_MESSAGE_PATH = new RegExp(
  `^/api${apiRoutes.sendMessage.path.replace(/:[A-Za-z]+/g, "[^/]+")}$`,
);

function tooLarge(): Response {
  return apiErrorResponse({ status: 413, code: "bad_request", message: "Request body too large" });
}

const sendMessageLimit = bodyLimit({ maxSize: MAX_SEND_MESSAGE_BODY_BYTES, onError: tooLarge });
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

export function createApp({
  auth,
  network,
  log,
  webDistDir,
  mountRoutes,
}: {
  auth: CanopyAuth;
  network: NetworkConfig;
  log: Logger;
  /** The web build output; see {@link mountWebApp}. */
  webDistDir: string;
  /** Adds feature routes to the session-checked `/api` router. */
  mountRoutes: (api: Hono<ApiEnv>) => void;
}): Hono {
  const app = new Hono();
  app.onError(handleApiError({ log }));
  app.use(hostCheck(network));

  app.get("/healthz", (c) => c.json({ ok: true, version }));

  app.use("/api/*", (c, next) =>
    SEND_MESSAGE_PATH.test(c.req.path) ? sendMessageLimit(c, next) : defaultLimit(c, next),
  );
  // better-auth's Hono integration: hand the raw Request to `auth.handler`
  // (`better-auth/dist/types/auth.d.mts:8`, `handler: (request: Request) => Promise<Response>`).
  app.on(["GET", "POST"], `${AUTH_BASE_PATH}/*`, (c) => auth.handler(c.req.raw));

  const api = new Hono<ApiEnv>();
  api.use(
    requireSession({
      auth,
      onUnauthorized: () =>
        apiErrorResponse({ status: 401, code: "unauthorized", message: "Sign-in required" }),
    }),
  );
  mountRoutes(api);
  // Last, so it only catches what no feature matched. (A mounted app's `notFound` is never called.)
  api.all("*", () =>
    apiErrorResponse({ status: 404, code: "not_found", message: "No such route" }),
  );
  app.route("/api", api);

  mountWebApp({ app, distDir: webDistDir, log });

  return app;
}
