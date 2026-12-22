/** The preview proxy with real sockets, in front of an app that echoes what it receives. */
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import type { AppAddress } from "../preview-process";
import { openPreviewProxy, type PreviewProxy } from "../preview-proxy";

const SESSION = "__Secure-better-auth.session_token=secret";
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

/** Records every request that reaches the app, HTTP and WebSocket. */
async function app(): Promise<{ address: AppAddress; seen: IncomingMessage["headers"][] }> {
  const seen: IncomingMessage["headers"][] = [];
  const server = createServer((req, res) => {
    seen.push(req.headers);
    res.setHeader("set-cookie", ["theme=dark", `${SESSION}; Path=/`]);
    res.end("the app");
  });
  const sockets = new WebSocketServer({ server });
  sockets.on("connection", (socket, req) => {
    seen.push(req.headers);
    socket.on("message", (data) => socket.send(`echo ${String(data)}`));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    for (const socket of sockets.clients) socket.terminate();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { address: { host: "127.0.0.1", port: (server.address() as AddressInfo).port }, seen };
}

async function open(): Promise<{ proxy: PreviewProxy; port: number }> {
  const port = await freePort();
  const proxy = await openPreviewProxy({
    port,
    hasSession: async (cookie) => cookie.includes(SESSION),
    signInUrl: "https://box.tail.ts.net/",
    onRequest: () => undefined,
  });
  cleanups.push(() => proxy.close());
  return { proxy, port };
}

/** The echoed message, or the status the upgrade was refused with. */
function echo(port: number, cookie: string): Promise<string | number> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`ws://127.0.0.1:${port}/hmr`, { headers: { cookie } });
    socket.on("open", () => socket.send("ping"));
    socket.on("message", (data) => {
      resolve(String(data));
      socket.close();
    });
    socket.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    socket.on("error", reject);
  });
}

describe("openPreviewProxy", () => {
  it("answers 401 without a session and never reaches the app, for HTTP and WebSocket", async () => {
    const { proxy, port } = await open();
    const { address, seen } = await app();
    proxy.setTarget(address);

    const res = await fetch(`http://127.0.0.1:${port}/`, { headers: { cookie: "theme=dark" } });
    expect(res.status).toBe(401);
    expect(await res.text()).toContain('href="https://box.tail.ts.net/"');
    // `ws` reports a refused upgrade as a response or as an error; both name the status.
    await expect(
      echo(port, "theme=dark").then((status) => {
        throw new Error(String(status));
      }),
    ).rejects.toThrow(/401/);
    expect(seen).toEqual([]);
  });

  it("forwards with Host rewritten, the public origin, and no session cookie either way", async () => {
    const { proxy, port } = await open();
    const { address, seen } = await app();
    proxy.setTarget(address);

    const res = await fetch(`http://127.0.0.1:${port}/`, {
      headers: { cookie: `theme=dark; ${SESSION}`, "x-forwarded-proto": "https" },
    });
    expect([res.status, await res.text()]).toEqual([200, "the app"]);
    expect(res.headers.getSetCookie()).toEqual(["theme=dark"]);
    expect(seen[0]).toMatchObject({
      host: `localhost:${address.port}`,
      cookie: "theme=dark",
      "x-forwarded-proto": "https",
      "x-forwarded-host": `127.0.0.1:${port}`,
      "x-forwarded-port": String(port),
    });

    expect(await echo(port, SESSION)).toBe("echo ping");
    expect(seen[1]?.cookie).toBeUndefined();
  });

  it("answers 503 before the app is up and 502 when it is gone", async () => {
    const { proxy, port } = await open();
    const get = () => fetch(`http://127.0.0.1:${port}/`, { headers: { cookie: SESSION } });
    expect((await get()).status).toBe(503);
    proxy.setTarget({ host: "127.0.0.1", port: await freePort() });
    expect((await get()).status).toBe(502);
  });
});
