/**
 * The preview proxy with real sockets: an upstream that echoes what it receives, and requests
 * with and without a session cookie.
 */
import { createServer, request, type Server } from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import type { GatewayHandle } from "./preview-manager";
import { createProxyGateway, type PreviewPublisher } from "./proxy-gateway";

const SESSION = "__Secure-better-auth.session_token=secret";
const PROXY_PORT = 47461;
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** Answers with the request's host and cookie; upgrades echo bytes back after a 101. */
async function upstream(): Promise<number> {
  const server: Server = createServer((req, res) => {
    res.end(JSON.stringify({ host: req.headers.host, cookie: req.headers.cookie ?? null }));
  });
  const sockets = new Set<Socket>();
  server.on("upgrade", (req, socket: Socket) => {
    sockets.add(socket);
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `X-Cookie: ${req.headers.cookie ?? "none"}\r\n\r\n`,
    );
    socket.on("data", (chunk) => socket.write(chunk));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy();
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  );
  const address = server.address() as AddressInfo;
  return address.port;
}

async function openGateway(publisher?: PreviewPublisher): Promise<{
  handle: GatewayHandle;
  requests: number[];
}> {
  const requests: number[] = [];
  const gateway = createProxyGateway({
    hasSession: async (headers) => (headers.get("cookie") ?? "").includes(SESSION),
    signInUrl: "https://box.tail.ts.net/",
    ...(publisher === undefined ? {} : { publisher }),
  });
  const handle = await gateway.open({
    proxyPort: PROXY_PORT,
    onRequest: () => requests.push(Date.now()),
  });
  cleanups.push(() => handle.close());
  return { handle, requests };
}

function get(cookie?: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    request(
      {
        host: "127.0.0.1",
        port: PROXY_PORT,
        path: "/x",
        headers: cookie === undefined ? {} : { cookie },
      },
      (res) => {
        let body = "";
        res.on("data", (chunk: Buffer) => (body += chunk.toString()));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      },
    )
      .on("error", reject)
      .end();
  });
}

describe("createProxyGateway", () => {
  it("refuses a request without a pi-canopy session and links to sign-in", async () => {
    const { handle, requests } = await openGateway();
    handle.setTarget(await upstream());
    const res = await get("theme=dark");
    expect(res.status).toBe(401);
    expect(res.body).toContain("Sign in to pi-canopy first");
    expect(res.body).toContain('href="https://box.tail.ts.net/"');
    expect(requests).toEqual([]);
  });

  it("forwards a signed-in request with the session cookies stripped and Host rewritten", async () => {
    const { handle, requests } = await openGateway();
    const port = await upstream();
    handle.setTarget(port);
    const res = await get(`theme=dark; ${SESSION}; better-auth.session_data=abc`);
    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ host: `127.0.0.1:${port}`, cookie: "theme=dark" });
    expect(requests).toHaveLength(1);
    // Only session cookies: the header is dropped, not sent empty.
    expect(JSON.parse((await get(SESSION)).body)).toMatchObject({ cookie: null });
  });

  it("answers 503 until the preview has a target, and 502 when the target is gone", async () => {
    const { handle } = await openGateway();
    expect((await get(SESSION)).status).toBe(503);
    handle.setTarget(1); // nothing listens on port 1
    const res = await get(SESSION);
    expect(res.status).toBe(502);
    expect(res.body).toContain("The preview did not answer");
  });

  it("passes a signed-in WebSocket upgrade through, and refuses one without a session", async () => {
    const { handle } = await openGateway();
    handle.setTarget(await upstream());
    const upgrade = (cookie: string) =>
      new Promise<{ status: number; echo?: string; cookie?: string }>((resolve, reject) => {
        const req = request({
          host: "127.0.0.1",
          port: PROXY_PORT,
          path: "/hmr",
          headers: { connection: "Upgrade", upgrade: "websocket", cookie },
        });
        req.on("upgrade", (res, socket: Socket) => {
          socket.once("data", (chunk) => {
            resolve({
              status: res.statusCode ?? 0,
              echo: chunk.toString(),
              cookie: String(res.headers["x-cookie"]),
            });
            socket.destroy();
          });
          socket.write("ping");
        });
        req.on("response", (res) => resolve({ status: res.statusCode ?? 0 }));
        req.on("error", reject);
        req.end();
      });
    expect(await upgrade(`a=1; ${SESSION}`)).toEqual({ status: 101, echo: "ping", cookie: "a=1" });
    expect(await upgrade("a=1")).toEqual({ status: 401 });
  });

  it("publishes the port, and unpublishes it on close", async () => {
    const calls: string[] = [];
    const { handle } = await openGateway({
      publish: async (port) => {
        calls.push(`publish ${port}`);
        return `https://box.tail.ts.net:${port}/`;
      },
      unpublish: async (port) => {
        calls.push(`unpublish ${port}`);
      },
    });
    expect(handle.url).toBe(`https://box.tail.ts.net:${PROXY_PORT}/`);
    await handle.close();
    expect(calls).toEqual([`publish ${PROXY_PORT}`, `unpublish ${PROXY_PORT}`]);
  });
});
