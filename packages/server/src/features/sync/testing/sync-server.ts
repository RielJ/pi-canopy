/**
 * Test helpers for sync: a listening server (auth, models, threads, runs, sync) on a temp directory
 * with a scripted model provider, a temp git repository for roots, and a `ws` client that records
 * every frame. No network beyond loopback.
 */
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Provider } from "@earendil-works/pi-ai/models";
import { CreateRootResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { type ServerMessage, ServerMessageSchema } from "@pi-canopy/shared/sync/messages";
import { pino } from "pino";
import WebSocket from "ws";
import { networkConfigFor, serverPathsFor } from "@/app/config";
import { type CanopyServer, createServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { EMPTY_AUTH_CONTEXT, pair, TEST_ORIGIN, writeJson } from "@/app/testing";
import { createRunsFeature, NO_RUN_PARTICIPANTS } from "@/features/runs/feature";
import { createProjectsFeature, type ProjectsFeature } from "@/features/projects/feature";
import { createThreadsFeature, type ThreadsFeature } from "@/features/threads/feature";
import { createSyncFeature, type SyncFeature, type SyncFeatureOptions } from "../feature";

export type SyncServer = {
  readonly server: CanopyServer;
  readonly threads: ThreadsFeature;
  /** Set when booted with `withProjects`; roots then need a project (FR-P3). */
  readonly projects: ProjectsFeature | undefined;
  readonly sync: SyncFeature;
  readonly token: string;
  readonly cookie: string;
  readonly port: number;
  readonly repoPath: string;
};

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

/** A git repository with one commit, for `POST /roots`. */
export async function createRepo(dir: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, env: GIT_ENV });
  git("init", "--quiet", "--initial-branch=main");
  await writeFile(join(dir, "README.md"), "hello sync\n");
  git("add", "-A");
  git("commit", "--quiet", "-m", "initial");
  return dir;
}

export async function bootSyncServer({
  dir,
  provider,
  sync: syncOptions = {},
  withProjects = false,
}: {
  dir: string;
  provider: Provider;
  sync?: Omit<SyncFeatureOptions, "threads" | "projects">;
  /** Compose the projects feature as `run-server.ts` does: roots need a project, and the `projects` topic answers. */
  withProjects?: boolean;
}): Promise<SyncServer> {
  const paths = serverPathsFor({ dataDir: join(dir, "data"), configDir: join(dir, "config") });
  const agentDir = join(dir, "pi-agent");
  await writeJson(join(agentDir, "settings.json"), {
    defaultProvider: provider.id,
    defaultModel: "faux-1",
  });
  const repoPath = await createRepo(join(dir, "repo"));
  let projects: ProjectsFeature | undefined;
  const threads = createThreadsFeature(
    withProjects ? { projects: () => (projects ?? never()).service() } : {},
  );
  projects = withProjects ? createProjectsFeature({ threads }) : undefined;
  const sync = createSyncFeature({
    threads,
    ...syncOptions,
    ...(projects === undefined ? {} : { projects }),
  });
  const server = await createServer({
    paths,
    modelsPaths: {
      authJson: join(agentDir, "auth.json"),
      modelsJson: join(agentDir, "models.json"),
      settingsJson: join(agentDir, "settings.json"),
      canopyConfigJson: paths.configJson,
    },
    // Port 0: a free port. The web origin stays `TEST_ORIGIN`, as a Vite dev server's would.
    network: networkConfigFor({ port: 0, trustedOrigins: [TEST_ORIGIN] }),
    features: [
      modelsFeature,
      threads,
      ...(projects === undefined ? [] : [projects]),
      createRunsFeature({
        threads,
        cavemanMode: "off",
        projectContextAgentDir: false,
        participants: NO_RUN_PARTICIPANTS,
      }),
      sync,
    ],
    log: pino({ level: "silent" }),
    authContext: EMPTY_AUTH_CONTEXT,
    providers: () => [provider],
  });
  try {
    const { token, cookie } = await pair(server);
    const { port } = await server.listen();
    return { server, threads, projects, sync, token, cookie, port, repoPath };
  } catch (error) {
    await server.close();
    throw error;
  }
}

function never(): never {
  throw new Error("projects feature is not composed");
}

/** One `/api` request with the bearer token. */
export async function callApi(
  booted: SyncServer,
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  const res = await booted.server.app.request(`${TEST_ORIGIN}/api${path}`, {
    method,
    headers: {
      authorization: `Bearer ${booted.token}`,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: await res.json() };
}

let requestCount = 0;
export function nextRequestId(): string {
  requestCount += 1;
  return `sync-req-${requestCount}`;
}

export async function createRoot(
  booted: SyncServer,
  title = "Sync root",
  repoPath = booted.repoPath,
): Promise<string> {
  const res = await callApi(booted, "POST", "/roots", {
    requestId: nextRequestId(),
    title,
    repoPath,
  });
  if (res.status !== 201) throw new Error(`POST /roots: ${res.status} ${JSON.stringify(res.json)}`);
  return CreateRootResponseSchema.parse(res.json).root.id;
}

export async function sendMessage(booted: SyncServer, threadId: string, text: string) {
  return callApi(booted, "POST", `/threads/${threadId}/messages`, {
    requestId: nextRequestId(),
    text,
  });
}

/** The outcome of an upgrade attempt: the HTTP status of a refusal, or an open client. */
export type Attempt =
  | { readonly kind: "open"; readonly client: TestClient }
  | { readonly kind: "refused"; readonly status: number };

export type Frame = { readonly at: number; readonly message: ServerMessage };

export type TestClient = {
  readonly ws: WebSocket;
  readonly frames: Frame[];
  send(value: unknown): void;
  /** Resolves with the first frame from `start` on that matches. */
  next<T extends ServerMessage>(
    match: (message: ServerMessage) => message is T,
    options?: { start?: number; timeoutMs?: number },
  ): Promise<T>;
  closed: Promise<{ code: number; reason: string }>;
  close(): Promise<void>;
};

export function connect({
  port,
  origin = TEST_ORIGIN,
  cookie,
  bearer,
  path = "/ws",
  options = {},
}: {
  port: number;
  origin?: string | null;
  cookie?: string;
  bearer?: string;
  path?: string;
  options?: WebSocket.ClientOptions;
}): Promise<Attempt> {
  const headers: Record<string, string> = {};
  if (cookie !== undefined) headers.cookie = cookie;
  if (bearer !== undefined) headers.authorization = `Bearer ${bearer}`;
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, {
    headers,
    ...(origin === null ? {} : { origin }),
    ...options,
  });
  const frames: Frame[] = [];
  const waiters = new Set<() => void>();
  ws.on("message", (data) => {
    const text = Array.isArray(data)
      ? Buffer.concat(data).toString("utf8")
      : data instanceof ArrayBuffer
        ? Buffer.from(data).toString("utf8")
        : data.toString("utf8");
    frames.push({ at: performance.now(), message: ServerMessageSchema.parse(JSON.parse(text)) });
    for (const wake of waiters) wake();
  });
  const closed = new Promise<{ code: number; reason: string }>((resolve) => {
    ws.on("close", (code, reason) => resolve({ code, reason: reason.toString("utf8") }));
  });
  const client: TestClient = {
    ws,
    frames,
    send: (value) => ws.send(typeof value === "string" ? value : JSON.stringify(value)),
    next(match, { start = 0, timeoutMs = 5_000 } = {}) {
      return new Promise((resolve, reject) => {
        const check = () => {
          for (const frame of frames.slice(start)) {
            if (match(frame.message)) {
              cleanup();
              resolve(frame.message);
              return true;
            }
          }
          return false;
        };
        const timer = setTimeout(() => {
          cleanup();
          reject(new Error(`no matching frame in ${timeoutMs} ms; got ${JSON.stringify(frames)}`));
        }, timeoutMs);
        const cleanup = () => {
          clearTimeout(timer);
          waiters.delete(wake);
        };
        const wake = () => void check();
        if (!check()) waiters.add(wake);
      });
    },
    closed,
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
    ws.once("error", (err) => reject(err));
  });
}

/** `connect` that must succeed. */
export async function open(input: Parameters<typeof connect>[0]): Promise<TestClient> {
  const attempt = await connect(input);
  if (attempt.kind !== "open") throw new Error(`upgrade refused with ${attempt.status}`);
  return attempt.client;
}
