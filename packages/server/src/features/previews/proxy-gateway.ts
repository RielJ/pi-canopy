/**
 * The preview proxy: one HTTP server per preview on `127.0.0.1:<proxyPort>`, in front of the dev
 * server on its own port. It is what Tailscale Serve publishes, so it is the only way in from the
 * phone.
 *
 * - Every request and WebSocket upgrade needs a pi-canopy session. Cookies are host-scoped, not
 *   port-scoped, so the session cookie the app set reaches every preview port on the same host.
 * - The session cookies are stripped before forwarding: the dev server runs code an agent wrote,
 *   and must never see the session token.
 * - `Host` becomes `127.0.0.1:<appPort>` (`changeOrigin`), which dev servers with a host check
 *   (Vite's `allowedHosts`) accept by default.
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { Socket } from "node:net";
import type { Duplex } from "node:stream";
import { ProxyServer } from "httpxy";
import type { GatewayHandle, PreviewGateway } from "./preview-manager";

/** Puts a proxy port on the tailnet; `url` is null when it is not published. */
export type PreviewPublisher = {
  publish(proxyPort: number): Promise<string | null>;
  unpublish(proxyPort: number): Promise<void>;
};

const NO_PUBLISHER: PreviewPublisher = {
  publish: async () => null,
  unpublish: async () => undefined,
};

/** better-auth's cookies, with the `__Secure-` prefix it adds over HTTPS. */
const SESSION_COOKIE = /^(?:__Secure-|__Host-)?better-auth\./;

export function createProxyGateway({
  hasSession,
  signInUrl,
  publisher = NO_PUBLISHER,
}: {
  /** True when these request headers carry a valid pi-canopy session. */
  hasSession: (headers: Headers) => Promise<boolean>;
  /** Where the 401 page sends the user; null leaves the link out. */
  signInUrl: string | null;
  publisher?: PreviewPublisher;
}): PreviewGateway {
  return {
    async open({ proxyPort, onRequest }): Promise<GatewayHandle> {
      let appPort: number | null = null;
      const proxy = new ProxyServer({ changeOrigin: true, xfwd: true, ws: true });
      proxy.on("error", (_err, _req, res) => {
        if (res === undefined) return;
        if ("writeHead" in res) {
          if (!res.headersSent) page(res, 502, "The preview did not answer", { retry: true });
          else res.end();
        } else {
          res.destroy();
        }
      });

      // Upgraded sockets leave the HTTP server's bookkeeping, so close() has to end them itself.
      const upgraded = new Set<Duplex>();
      const server = createServer((req, res) => {
        void (async () => {
          if (!(await hasSession(headersOf(req)))) {
            page(res, 401, "Sign in to pi-canopy first", { link: signInUrl });
            return;
          }
          if (appPort === null) {
            page(res, 503, "The preview is starting", { retry: true });
            return;
          }
          onRequest();
          stripSessionCookies(req);
          await proxy.web(req, res, { target: `http://127.0.0.1:${appPort}` });
        })().catch(() => {
          if (!res.headersSent) page(res, 500, "The preview proxy failed", {});
          else res.end();
        });
      });
      server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
        upgraded.add(socket);
        socket.once("close", () => upgraded.delete(socket));
        void (async () => {
          if (!(await hasSession(headersOf(req))) || appPort === null) {
            socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
            return;
          }
          onRequest();
          stripSessionCookies(req);
          // Node's HTTP server hands `upgrade` a net.Socket; the type only says Duplex.
          if (!(socket instanceof Socket)) {
            socket.destroy();
            return;
          }
          await proxy.ws(req, socket, { target: `http://127.0.0.1:${appPort}` }, head);
        })().catch(() => socket.destroy());
      });

      await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen({ port: proxyPort, host: "127.0.0.1", exclusive: true }, () => {
          server.off("error", reject);
          resolve();
        });
      });

      let url: string | null;
      try {
        url = await publisher.publish(proxyPort);
      } catch (err) {
        await closeServer(server);
        throw err;
      }

      return {
        url,
        setTarget(port) {
          appPort = port;
        },
        async close() {
          appPort = null;
          try {
            await publisher.unpublish(proxyPort);
          } finally {
            for (const socket of upgraded) socket.destroy();
            await closeServer(server);
          }
        },
      };
    },
  };
}

/** A small HTML page; `retry` reloads it every 2 s, `link` offers a way to pi-canopy. */
function page(
  res: ServerResponse,
  status: number,
  title: string,
  { retry = false, link = null }: { retry?: boolean; link?: string | null },
): void {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
  });
  const refresh = retry ? '<meta http-equiv="refresh" content="2">' : "";
  const anchor = link === null ? "" : `<p><a href="${escapeHtml(link)}">Open pi-canopy</a></p>`;
  res.end(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
      `${refresh}<title>${title}</title>` +
      `<body style="font:15px system-ui;margin:3rem auto;max-width:28rem;padding:0 1rem">` +
      `<h1 style="font-size:18px">${title}</h1>${anchor}</body>`,
  );
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
}

function headersOf(req: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    for (const each of Array.isArray(value) ? value : [value]) headers.append(name, each);
  }
  return headers;
}

/** Removes better-auth's cookies from the request before it is forwarded. */
export function stripSessionCookies(req: IncomingMessage): void {
  const cookie = req.headers.cookie;
  if (cookie === undefined) return;
  const kept = cookie
    .split(";")
    .map((part) => part.trim())
    .filter((part) => part !== "" && !SESSION_COOKIE.test(part.split("=", 1)[0] ?? ""));
  // Node refuses to send a header whose value is undefined, so drop it.
  if (kept.length === 0) delete req.headers.cookie;
  else req.headers.cookie = kept.join("; ");
}

function closeServer(server: ReturnType<typeof createServer>): Promise<void> {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
}
