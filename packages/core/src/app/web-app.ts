/**
 * Serves the built web app (`packages/web/dist`) so the pair link `http://<bind>:<port>/pair#ott=…`
 * (spec §7) opens on the server's own origin.
 *
 * - A file under `dist` is served as is. Vite's hashed `/assets/*` files are cached for a year;
 *   everything else, `index.html` included, is `no-cache`. Text and WebAssembly go gzipped.
 * - Any other GET falls back to `index.html` (client-side routes such as `/pair` and `/chats/x`),
 *   except a missing `/assets/*` file: a stale chunk gets a 404, not HTML the browser would try to
 *   run as JavaScript.
 * - `/api/*` and `/ws` never reach this handler's fallback. `/api` has its own router (with the
 *   session check) mounted before this one; a plain GET on `/ws` (no upgrade) is a JSON 404.
 * - With no `dist/index.html` at boot, one warning names `just build` and every page GET returns a
 *   503 page saying to build the web app. Restart the server after building.
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { serveStatic } from "@hono/node-server/serve-static";
import type { Context, Hono } from "hono";
import { compress } from "hono/compress";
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

/** Tells one server process from the next. `GET /healthz` sends it as {@link BOOT_HEADER}. */
export const BOOT_ID = randomUUID();
export const BOOT_HEADER = "x-canopy-boot";

/**
 * Shown for the second a restart onto a new build takes. It loads the same address again once
 * another server process answers: a reload the old one takes while it closes would fail.
 */
export const UPDATING_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#091018">
<title>pi-canopy</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#091018;color:#9aa7b4;font:14px system-ui,sans-serif}</style>
</head>
<body>
<p role="status">Updating pi-canopy…</p>
<script>
const again = () => setTimeout(async () => {
  const up = await fetch("/healthz", { cache: "no-store" }).then(
    (r) => r.ok && r.headers.get("${BOOT_HEADER}") !== "${BOOT_ID}",
    () => false,
  );
  if (up) location.reload(); else again();
}, 250);
again();
</script>
</body>
</html>
`;

/** A person opening or refreshing a page, not a script, an asset, a frame or a browser's prefetch. */
function isPageLoad(c: Context): boolean {
  return (
    c.req.header("sec-fetch-mode") === "navigate" &&
    c.req.header("sec-fetch-dest") === "document" &&
    c.req.header("sec-purpose") === undefined
  );
}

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
  switchesOnPageLoad,
}: {
  app: Hono;
  /** Absolute path of the web build output. */
  distDir: string;
  log: Logger;
  /** See `ServerFeature.switchesOnPageLoad`. */
  switchesOnPageLoad: () => Promise<boolean>;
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
    compress(),
    async (c, next) => {
      if (isServerPath(c.req.path)) return serverPathNotFound();
      if (isPageLoad(c) && (await switchesOnPageLoad())) {
        c.header("Cache-Control", "no-store");
        return c.html(UPDATING_HTML);
      }
      // Set before `serveStatic` builds its response (its `onFound` runs too late to add headers).
      // The fallback below overwrites it when no file matched.
      c.header("Cache-Control", c.req.path.startsWith(ASSETS_PREFIX) ? IMMUTABLE_CACHE : NO_CACHE);
      await next();
    },
    files,
    spaFallback,
  );
}
