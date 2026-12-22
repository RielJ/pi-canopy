/**
 * The proxy in front of one preview: an HTTP server on `127.0.0.1:<port>`, and the only way in from
 * the phone, because its port is the one Tailscale Serve publishes.
 *
 * - Every request and WebSocket upgrade needs the pi-canopy session cookie. Cookies belong to a
 *   host, not a port, so the cookie pi-canopy set reaches each preview port on that host.
 * - The session cookies are removed before a request is forwarded, and an app cannot set them: the
 *   app is code an agent wrote.
 * - `Host` becomes `localhost:<app port>`, which dev servers that check it accept (Vite's
 *   `allowedHosts`). `X-Forwarded-*` carry the origin the browser used.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Socket } from "node:net";
import type { Duplex } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { ProxyServer } from "httpxy";
import type { AppAddress } from "./preview-process";

export type PreviewProxy = {
  /** Where requests go; null while the command does not answer yet. */
  setTarget(address: AppAddress | null): void;
  close(): Promise<void>;
};

/** True when this `Cookie` header carries a valid pi-canopy session. */
export type HasSession = (cookie: string) => Promise<boolean>;

/** better-auth's cookies, with the prefix it adds over HTTPS. */
const SESSION_COOKIE = /^\s*(?:__Secure-|__Host-)?better-auth\./;

/** Rejects when the port cannot be bound. */
export async function openPreviewProxy({
  port,
  hasSession,
  signInUrl,
  onRequest,
}: {
  port: number;
  hasSession: HasSession;
  /** Where the 401 page sends the user. */
  signInUrl: string;
  /** A signed-in request reached the app. */
  onRequest: () => void;
}): Promise<PreviewProxy> {
  let target: AppAddress | null = null;
  const proxy = new ProxyServer({ ws: true });
  proxy.on("proxyRes", (proxyRes) => {
    const cookies = proxyRes.headers["set-cookie"];
    if (cookies === undefined) return;
    proxyRes.headers["set-cookie"] = cookies.filter((cookie) => !SESSION_COOKIE.test(cookie));
  });
  // Without a listener httpxy throws; the response is answered where `web` and `ws` are awaited.
  proxy.on("error", (_error, _req, res) => {
    if (res !== undefined && "writeHead" in res) appGone(res);
    else res?.destroy();
  });

  const signedIn = async (req: IncomingMessage): Promise<boolean> => {
    const { cookie } = req.headers;
    return cookie !== undefined && (await hasSession(cookie));
  };

  // Upgraded sockets leave the HTTP server's bookkeeping, so close() ends them itself.
  const upgraded = new Set<Duplex>();
  const server = createServer((req, res) => {
    void (async () => {
      if (!(await signedIn(req))) {
        page(res, { status: 401, title: "Sign in to pi-canopy first", link: signInUrl });
        return;
      }
      if (target === null) {
        page(res, { status: 503, title: "The preview is starting", retry: true });
        return;
      }
      onRequest();
      forwardHeaders(req, target);
      await proxy.web(req, res, { target: urlOf(target) });
    })().catch(() => appGone(res));
  });
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    upgraded.add(socket);
    socket.once("close", () => upgraded.delete(socket));
    socket.on("error", () => socket.destroy());
    void (async () => {
      if (!(await signedIn(req))) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      // Node types an upgraded socket as a Duplex; it is a net.Socket.
      if (target === null || !(socket instanceof Socket)) {
        socket.end(
          "HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n",
        );
        return;
      }
      onRequest();
      forwardHeaders(req, target);
      await proxy.ws(req, socket, { target: urlOf(target) }, head);
    })().catch(() => socket.destroy());
  });

  await listenOnceFree(server, port);
  return {
    setTarget(address) {
      target = address;
    },
    close() {
      target = null;
      for (const socket of upgraded) socket.destroy();
      return new Promise((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      });
    },
  };
}

const REBIND_MS = 500;

/**
 * Tries a busy port again for a moment. A child process that another thread is starting holds a copy
 * of every open socket until it runs its program, so a port just closed can stay busy for up to
 * about 50 ms (measured with Bun and Node; vitest runs test files as threads).
 */
async function listenOnceFree(server: Server, port: number): Promise<void> {
  const deadline = Date.now() + REBIND_MS;
  for (;;) {
    try {
      await listen(server, port);
      return;
    } catch (error) {
      const busy = error instanceof Error && "code" in error && error.code === "EADDRINUSE";
      if (!busy || Date.now() >= deadline) throw error;
      await sleep(20);
    }
  }
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen({ port, host: "127.0.0.1", exclusive: true }, () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function urlOf({ host, port }: AppAddress): string {
  return `http://${host === "::1" ? "[::1]" : host}:${port}`;
}

/** Rewrites what the app sees: its own host, the browser's origin, and no pi-canopy session. */
function forwardHeaders(req: IncomingMessage, { port }: AppAddress): void {
  const { headers } = req;
  const publicHost = headers.host ?? "";
  // Tailscale Serve sets the proto; a request on this machine has none.
  const proto = headers["x-forwarded-proto"] === "https" ? "https" : "http";
  headers["x-forwarded-proto"] = proto;
  headers["x-forwarded-host"] = publicHost;
  headers["x-forwarded-port"] =
    /:(\d+)$/.exec(publicHost)?.[1] ?? (proto === "https" ? "443" : "80");
  headers.host = `localhost:${port}`;
  const kept = (headers.cookie ?? "")
    .split(";")
    .filter((part) => part.trim() !== "" && !SESSION_COOKIE.test(part))
    .map((part) => part.trim());
  // Node refuses to send a header whose value is undefined, so it goes.
  if (kept.length === 0) delete headers.cookie;
  else headers.cookie = kept.join("; ");
}

function appGone(res: ServerResponse): void {
  if (res.headersSent) res.end();
  else page(res, { status: 502, title: "The preview did not answer", retry: true });
}

/** A small HTML page; `retry` reloads it every 2 s, `link` offers a way to pi-canopy. */
function page(
  res: ServerResponse,
  {
    status,
    title,
    retry = false,
    link,
  }: { status: number; title: string; retry?: boolean; link?: string },
): void {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
  });
  const refresh = retry ? '<meta http-equiv="refresh" content="2">' : "";
  const anchor =
    link === undefined ? "" : `<p><a href="${escapeHtml(link)}">Open pi-canopy</a></p>`;
  res.end(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
      `${refresh}<title>${title}</title>` +
      `<body style="font:15px system-ui;margin:3rem auto;max-width:28rem;padding:0 1rem">` +
      `<h1 style="font-size:18px">${title}</h1>${anchor}</body>`,
  );
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"]/g, (character) => `&#${character.charCodeAt(0)};`);
}
