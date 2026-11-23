/**
 * Serves the built web app (`packages/web/dist`) so the pair link `http://<bind>:<port>/pair#ott=…`
 * (spec §7) opens on the server's own origin.
 *
 * - A file under `dist` is served as is. Vite's hashed `/assets/*` files are cached for a year;
 *   everything else, `index.html` included, is `no-cache`.
 * - Any other GET falls back to `index.html` (client-side routes such as `/pair` and `/chats/x`),
 *   except a missing `/assets/*` file: a stale chunk gets a 404, not HTML the browser would try to
 *   run as JavaScript.
 * - `/api/*` and `/ws` never reach this handler's fallback. `/api` has its own router (with the
 *   session check) mounted before this one; a plain GET on `/ws` (no upgrade) is a JSON 404.
 * - With no `dist/index.html` at boot, one warning names `just build` and every page GET returns a
 *   503 page saying to build the web app. Restart the server after building.
 */
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Context, Hono } from "hono";
import type { Logger } from "pino";
import { apiErrorResponse } from "./errors";

/** Vite's content-hashed output directory, relative to `dist`. */
const ASSETS_PREFIX = "/assets/";
export const IMMUTABLE_CACHE = "public, max-age=31536000, immutable";
export const NO_CACHE = "no-cache";

export const WEB_NOT_BUILT_HTML = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>pi-canopy: web app not built</title></head>
<body>
<h1>The web app is not built</h1>
<p>Run <code>just build</code> (or <code>just start</code>), then restart the server.</p>
</body>
</html>
`;

/** Paths the server owns outside the web app. */
function isServerPath(path: string): boolean {
  return path === "/api" || path.startsWith("/api/") || path === "/ws" || path.startsWith("/ws/");
}

function serverPathNotFound(): Response {
  return apiErrorResponse({ status: 404, code: "not_found", message: "No such route" });
}

export function mountWebApp({
  app,
  distDir,
  log,
}: {
  app: Hono;
  /** Absolute path of the web build output. */
  distDir: string;
  log: Logger;
}): void {
  const root = resolve(distDir);
  const indexHtml = join(root, "index.html");

  if (!existsSync(indexHtml)) {
    log.warn(
      { distDir: root },
      "web app not built: run `just build`, then restart; pages answer 503 until then",
    );
    app.get("*", (c) => {
      if (isServerPath(c.req.path)) return serverPathNotFound();
      c.header("Cache-Control", "no-store");
      return c.html(WEB_NOT_BUILT_HTML, 503);
    });
    return;
  }

  const files = serveStatic({ root });

  // Read on each request (it is small), so a rebuild with new hashes is picked up at once.
  const spaFallback = async (c: Context): Promise<Response> => {
    if (c.req.path.startsWith(ASSETS_PREFIX)) {
      c.header("Cache-Control", "no-store");
      return c.text("Not found", 404);
    }
    c.header("Cache-Control", NO_CACHE);
    return c.html(await readFile(indexHtml, "utf8"));
  };

  app.get(
    "*",
    async (c, next) => {
      if (isServerPath(c.req.path)) return serverPathNotFound();
      // Set before `serveStatic` builds its response (its `onFound` runs too late to add headers).
      // The fallback below overwrites it when no file matched.
      c.header("Cache-Control", c.req.path.startsWith(ASSETS_PREFIX) ? IMMUTABLE_CACHE : NO_CACHE);
      await next();
    },
    files,
    spaFallback,
  );
}
