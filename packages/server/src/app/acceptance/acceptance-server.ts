/**
 * Harness for the spec §10 acceptance tests. Unlike the per-feature helpers it boots the server
 * with the same feature list as `main.ts` (models, threads, runs, sync), listens on a real loopback
 * port, and talks to it only over HTTP and WebSocket: `fetch` with the session cookie the real
 * better-auth pairing set, and `ws` with the server's own origin. The model provider is the only
 * fake: pi-ai's faux provider, so nothing leaves the machine.
 */
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer as createNetServer } from "node:net";
import { join } from "node:path";
import type { Provider } from "@earendil-works/pi-ai/models";
import { CreateRootResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { type ServerMessage, ServerMessageSchema } from "@pi-canopy/shared/sync/messages";
import { pino } from "pino";
import WebSocket from "ws";
import { createFilesFeature } from "@/features/files/feature";
import { createImproveFeature } from "@/features/improve/feature";
import { createNextFeature } from "@/features/next/feature";
import { createPlansFeature } from "@/features/plans/feature";
import { createRunsFeature, NO_RUN_PARTICIPANTS } from "@/features/runs/feature";
import { createSyncFeature } from "@/features/sync/feature";
import { createThreadsFeature, type ThreadsFeature } from "@/features/threads/feature";
import { networkConfigFor, serverPathsFor } from "@/app/config";
import { type CanopyServer, createServer } from "@/app/create-server";
import { modelsFeature, shortNameOf } from "@/app/models-feature";
import { EMPTY_AUTH_CONTEXT, writeJson } from "@/app/testing";
import { TEST_GIT_ENV } from "@/lib/git/test-git-env";

export type AcceptanceServer = {
  readonly server: CanopyServer;
  readonly threads: ThreadsFeature;
  /**
   * `http://127.0.0.1:<port>`: where requests go. Also the origin the pair link points at and the
   * web app is served from, unless the server was booted with a `publicUrl`.
   */
  readonly origin: string;
  readonly port: number;
};

/** A free loopback port. The server needs it up front: its trusted origins include the port. */
export async function freePort(): Promise<number> {
  const probe = createNetServer();
  await new Promise<void>((resolve, reject) => {
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", resolve);
  });
  const address = probe.address();
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  if (address === null || typeof address === "string") throw new Error("no port from probe");
  return address.port;
}

const GIT_ENV = TEST_GIT_ENV;

/** A git repository with one commit, for `POST /roots`. Idempotent per path. */
export async function createRepo(path: string): Promise<string> {
  await mkdir(path, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: path, env: GIT_ENV });
  git("init", "--quiet", "--initial-branch=main");
  await writeFile(join(path, "README.md"), "hello acceptance\n");
  git("add", "-A");
  git("commit", "--quiet", "-m", "initial");
  return path;
}

/** The `index.html` written into the fake web build, so `/pair` answers like the real one. */
export const FAKE_INDEX_HTML = '<!doctype html><html><body><div id="root"></div></body></html>\n';

/**
 * Boot on `dir`, reusing what an earlier boot left there (`data/`, `config/`). `port` defaults to a
 * fresh free port; pass the same one to reboot a crashed server on its old origin.
 */
export async function bootAcceptanceServer({
  dir,
  provider,
  port,
  publicUrl,
}: {
  dir: string;
  provider: Provider;
  port?: number;
  /** `config.json` `publicUrl`: the origin a reverse proxy such as `tailscale serve` exposes. */
  publicUrl?: string;
}): Promise<AcceptanceServer> {
  const paths = serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") });
  const agentDir = join(dir, "pi-agent");
  await writeJson(join(agentDir, "settings.json"), {
    defaultProvider: provider.id,
    defaultModel: "faux-1",
  });
  const webDistDir = join(dir, "web-dist");
  await mkdir(webDistDir, { recursive: true });
  await writeFile(join(webDistDir, "index.html"), FAKE_INDEX_HTML);

  const listenPort = port ?? (await freePort());
  const threads = createThreadsFeature();
  const runs = createRunsFeature({
    threads,
    cavemanMode: "off",
    projectContextAgentDir: false,
    participants: NO_RUN_PARTICIPANTS,
  });
  const next = createNextFeature({ threads });
  const server = await createServer({
    paths,
    modelsPaths: {
      authJson: join(agentDir, "auth.json"),
      modelsJson: join(agentDir, "models.json"),
      settingsJson: join(agentDir, "settings.json"),
      canopyConfigJson: paths.configJson,
    },
    network: networkConfigFor({
      port: listenPort,
      ...(publicUrl === undefined ? {} : { publicUrl }),
    }),
    // Same list and order as `main.ts`; caveman off so `~/.config` is never read.
    features: [
      modelsFeature,
      threads,
      createPlansFeature({ threads }),
      runs,
      next,
      createSyncFeature({ threads, next, shortName: shortNameOf }),
      createFilesFeature({ threads }),
      createImproveFeature({ threads, runs }),
    ],
    log: pino({ level: "silent" }),
    authContext: EMPTY_AUTH_CONTEXT,
    providers: () => [provider],
    webDistDir,
  });
  try {
    const { port: bound } = await server.listen();
    return { server, threads, origin: `http://127.0.0.1:${bound}`, port: bound };
  } catch (error) {
    await server.close();
    throw error;
  }
}

/** The result of `POST /api/auth/one-time-token/verify` as a browser on the pair page sends it. */
export type VerifyResult = {
  readonly status: number;
  readonly json: unknown;
  /** `name=value` of the session cookie, or null when none was set. */
  readonly cookie: string | null;
  /** The whole `Set-Cookie` header of the session cookie (with its attributes), or null. */
  readonly setCookie: string | null;
};

/**
 * The session cookie's name: `better-auth.session_token`, with better-auth's `__Secure-` prefix
 * when its `baseURL` is https.
 */
const SESSION_COOKIE = /^(__Secure-)?better-auth\.session_token=/;

/**
 * What the web's pair page does with `#ott=<token>`: POST it from the page's origin. `origin` is
 * where the request goes and, unless `pageOrigin` is given, the Origin it sends. A page behind a
 * reverse proxy sends the proxy's origin while the request still reaches the loopback port.
 */
export async function verifyToken(
  origin: string,
  token: string,
  { pageOrigin = origin }: { pageOrigin?: string } = {},
): Promise<VerifyResult> {
  const res = await fetch(`${origin}/api/auth/one-time-token/verify`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json",
      origin: pageOrigin,
    },
    body: JSON.stringify({ token }),
  });
  const text = await res.text();
  const setCookie =
    res.headers.getSetCookie().find((header) => SESSION_COOKIE.test(header)) ?? null;
  const cookie = setCookie === null ? null : (setCookie.split(";")[0] ?? null);
  return {
    status: res.status,
    json: text === "" ? undefined : JSON.parse(text),
    cookie,
    setCookie,
  };
}

/** The `ott` in a pair link's fragment. */
export function ottOf(pairUrl: string): string {
  const ott = new URLSearchParams(new URL(pairUrl).hash.slice(1)).get("ott");
  if (ott === null || ott === "") throw new Error(`no ott in ${pairUrl}`);
  return ott;
}

/** Mint a link the way `main.ts` does, open it, and return the session cookie. */
export async function pairOverHttp(booted: AcceptanceServer): Promise<string> {
  const link = await booted.server.mintPairingLink({ port: booted.port });
  const result = await verifyToken(booted.origin, ottOf(link.url));
  if (result.status !== 200 || result.cookie === null) {
    throw new Error(`pairing failed: ${result.status} ${JSON.stringify(result.json)}`);
  }
  return result.cookie;
}

/** One same-origin `/api` request, as the web app sends it. `cookie: null` sends none. */
export async function api(
  booted: Pick<AcceptanceServer, "origin">,
  cookie: string | null,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const res = await fetch(`${booted.origin}/api${path}`, {
    method,
    headers: {
      origin: booted.origin,
      accept: "application/json",
      ...(cookie === null ? {} : { cookie }),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, json: text === "" ? undefined : JSON.parse(text) };
}

let requestCount = 0;
export function nextRequestId(prefix = "acc"): string {
  requestCount += 1;
  return `${prefix}-${process.pid}-${requestCount}`;
}

export async function createRoot({
  booted,
  cookie,
  repoPath,
  message,
}: {
  booted: AcceptanceServer;
  cookie: string;
  repoPath: string;
  message?: string;
}): Promise<string> {
  const res = await api(booted, cookie, "POST", "/roots", {
    requestId: nextRequestId("root"),
    title: "Acceptance root",
    repoPath,
    ...(message === undefined ? {} : { message }),
  });
  if (res.status !== 201) throw new Error(`POST /roots: ${res.status} ${JSON.stringify(res.json)}`);
  return CreateRootResponseSchema.parse(res.json).root.id;
}

/** An upgrade attempt: the HTTP status of a refusal, or an open socket. */
export type Upgrade =
  | { readonly kind: "open"; readonly client: SyncClient }
  | { readonly kind: "refused"; readonly status: number };

export type Frame = { readonly at: number; readonly raw: string; readonly message: ServerMessage };

export type SyncClient = {
  readonly frames: Frame[];
  send(value: unknown): void;
  /** Resolves with the arrival time of the first frame from index `start` on that matches. */
  waitFor(
    match: (frame: Frame) => boolean,
    options?: { start?: number; timeoutMs?: number },
  ): Promise<Frame>;
  close(): Promise<void>;
};

/** Open `/ws` as a browser tab on `origin` would. `origin: null` sends no Origin header. */
export function connectWs({
  port,
  origin,
  cookie,
}: {
  port: number;
  origin: string | null;
  cookie: string | null;
}): Promise<Upgrade> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, {
    headers: cookie === null ? {} : { cookie },
    ...(origin === null ? {} : { origin }),
  });
  const frames: Frame[] = [];
  const waiters = new Set<() => void>();
  ws.on("message", (data) => {
    const raw = Array.isArray(data)
      ? Buffer.concat(data).toString("utf8")
      : data instanceof ArrayBuffer
        ? Buffer.from(data).toString("utf8")
        : data.toString("utf8");
    frames.push({
      at: performance.now(),
      raw,
      message: ServerMessageSchema.parse(JSON.parse(raw)),
    });
    for (const wake of waiters) wake();
  });
  const closed = new Promise<void>((resolve) => ws.on("close", () => resolve()));
  const client: SyncClient = {
    frames,
    send: (value) => ws.send(JSON.stringify(value)),
    waitFor(match, { start = 0, timeoutMs = 5_000 } = {}) {
      return new Promise((resolve, reject) => {
        const check = (): boolean => {
          const found = frames.slice(start).find(match);
          if (found === undefined) return false;
          cleanup();
          resolve(found);
          return true;
        };
        const timer = setTimeout(() => {
          cleanup();
          reject(new Error(`no matching frame in ${timeoutMs} ms (${frames.length} frames)`));
        }, timeoutMs);
        const wake = () => void check();
        const cleanup = () => {
          clearTimeout(timer);
          waiters.delete(wake);
        };
        if (!check()) waiters.add(wake);
      });
    },
    async close() {
      if (ws.readyState !== ws.CLOSED) ws.close();
      await closed;
    },
  };
  return new Promise((resolve, reject) => {
    ws.once("open", () => resolve({ kind: "open", client }));
    ws.once("unexpected-response", (_req, res) => {
      res.resume();
      resolve({ kind: "refused", status: res.statusCode ?? 0 });
      ws.terminate();
    });
    ws.once("error", reject);
  });
}
