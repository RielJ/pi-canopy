/**
 * Loop factory FR-P6, FR-P7, AC-P3, §8: Remove refuses live work, Stop all clears it, re-adding
 * restores, and a missing folder makes the project's threads read-only.
 */
import { mkdtemp, realpath, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ApiErrorSchema,
  CreateRootResponseSchema,
  ListRootsResponseSchema,
  ListThreadsResponseSchema,
  ProjectResponseSchema,
  ProjectSettingsResponseSchema,
  StopAllProjectResponseSchema,
  apiRoutes,
} from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import type { ServerFeature } from "@/app/feature";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import type { ThreadsFeature } from "@/features/threads/feature";
import { IDLE_RUNTIME, type ThreadRuntime } from "@/features/threads/lifecycle/derive-status";
import type { ProjectsFeature } from "./feature";
import { createScopedThreads, createTestProject } from "./testing/create-test-project";

const TIMEOUT = 30_000;

let dir: string;
let server: CanopyServer;
let token: string;
let threads: ThreadsFeature;
let projects: ProjectsFeature;
/** Fake run state per thread; the fake `stop` sets it back to idle. */
let runtimes: Map<string, ThreadRuntime>;
let stopped: string[];
let awake: Set<string>;

async function call(method: string, path: string, body?: unknown) {
  const res = await server.app.request(`${TEST_ORIGIN}/api${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      origin: TEST_ORIGIN,
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, json: (await res.json()) as unknown };
}

let requests = 0;
async function createRoot(repoPath: string, title: string): Promise<string> {
  requests += 1;
  const res = await call("POST", "/roots", { requestId: `root-${requests}`, title, repoPath });
  expect(res.status).toBe(201);
  return CreateRootResponseSchema.parse(res.json).root.id;
}

async function rootIds(): Promise<string[]> {
  const res = await call("GET", "/roots");
  return ListRootsResponseSchema.parse(res.json).roots.map((root) => root.id);
}

async function threadIds(): Promise<string[]> {
  const res = await call("GET", "/threads");
  return ListThreadsResponseSchema.parse(res.json).threads.map((thread) => thread.id);
}

/** Wait for the projection to see a commit (it observes thread rows). */
async function until(check: () => boolean | Promise<boolean>): Promise<void> {
  for (let i = 0; i < 200; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("timed out");
}

/** Stands in for the runs feature: it registers the send routes after threads, as the server does. */
const fakeSends: ServerFeature = {
  name: "fake-sends",
  routes({ api }) {
    api.post(apiRoutes.sendMessage.path, (c) => c.json({ ok: true }, 202));
    api.post(apiRoutes.startThread.path, (c) => c.json({ ok: true }, 202));
  },
};

function setRuntime(threadId: string, runtime: Partial<ThreadRuntime>): void {
  runtimes.set(threadId, { ...IDLE_RUNTIME, ...runtime });
  threads.projection().runtimeChanged(threadId);
}

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "canopy-remove-")));
  runtimes = new Map();
  stopped = [];
  awake = new Set();
  ({ threads, projects } = createScopedThreads(
    {},
    {
      work: () => ({
        async stop(threadId) {
          stopped.push(threadId);
          setRuntime(threadId, {});
          return { kind: "accepted" };
        },
      }),
      isDriverAwake: (threadId) => awake.has(threadId),
    },
  ));
  server = await bootTestServer({ dir, features: [modelsFeature, threads, projects, fakeSends] });
  threads.projection().setRuntimeSource((id) => runtimes.get(id) ?? IDLE_RUNTIME);
  ({ token } = await pair(server));
});

afterEach(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

describe("remove and stop all (FR-P6, FR-P7)", () => {
  it(
    "refuses Remove while work is live, stops it all, then removes and hides every root",
    async () => {
      const { project, repo } = await createTestProject({
        projects: projects.service(),
        path: join(dir, "alpha"),
      });
      const other = await createTestProject({
        projects: projects.service(),
        path: join(dir, "beta"),
      });
      const running = await createRoot(repo.path, "Running");
      const queued = await createRoot(repo.path, "Queued");
      const conflicted = await createRoot(repo.path, "Conflicted");
      const kept = await createRoot(other.repo.path, "Other project");
      setRuntime(running, { run: "active" });
      setRuntime(queued, { queuePosition: 1 });
      setRuntime(kept, { run: "active" });

      const busy = await call("DELETE", `/projects/${project.id}`, { requestId: "rm-1" });
      expect(busy.status).toBe(409);
      const error = ApiErrorSchema.parse(busy.json).error;
      expect(error.code).toBe("project_busy");
      expect(error.liveThreads).toEqual([
        { id: running, rootId: running, title: "Running", reason: "running" },
        { id: queued, rootId: queued, title: "Queued", reason: "queued" },
      ]);

      // A merge conflict and an awake driver block too; Stop all leaves both.
      setRuntime(conflicted, { needsYou: "merge_conflict" });
      awake.add(running);
      const stop = await call("POST", `/projects/${project.id}/stop-all`, { requestId: "stop-1" });
      expect(stop.status).toBe(200);
      expect(StopAllProjectResponseSchema.parse(stop.json)).toEqual({
        ok: true,
        aborted: [running],
        dequeued: [queued],
      });
      expect(stopped.sort()).toEqual([running, queued].sort());

      const still = await call("DELETE", `/projects/${project.id}`, { requestId: "rm-2" });
      expect(ApiErrorSchema.parse(still.json).error.liveThreads).toEqual([
        { id: running, rootId: running, title: "Running", reason: "driver_awake" },
        { id: conflicted, rootId: conflicted, title: "Conflicted", reason: "merge_conflict" },
      ]);

      awake.clear();
      setRuntime(conflicted, {});
      const removed = await call("DELETE", `/projects/${project.id}`, { requestId: "rm-3" });
      expect(removed).toEqual({ status: 200, json: { ok: true } });
      expect(projects.service().get(project.id)?.removedAt).toBeTypeOf("number");

      await until(() => threads.projection().thread(conflicted)?.doc.deletedAt !== undefined);
      for (const id of [running, queued, conflicted]) {
        expect(threads.projection().thread(id)?.doc.deletedAt).toBeTypeOf("number");
      }
      expect(await rootIds()).toEqual([kept]);
      expect(await threadIds()).toEqual([kept]);
      const list = await call("GET", "/projects");
      expect(JSON.stringify(list.json)).not.toContain(project.id);

      // Removing again is acknowledged; the other project's live run is untouched.
      const again = await call("DELETE", `/projects/${project.id}`, { requestId: "rm-4" });
      expect(again.status).toBe(200);
      expect(stopped).not.toContain(kept);
    },
    TIMEOUT,
  );

  it(
    "answers 404 for an unknown project and stop-all with nothing live",
    async () => {
      const unknown = await call("DELETE", "/projects/nope", { requestId: "rm-1" });
      expect(unknown.status).toBe(404);
      const { project } = await createTestProject({
        projects: projects.service(),
        path: join(dir, "alpha"),
      });
      const stop = await call("POST", `/projects/${project.id}/stop-all`, { requestId: "s-1" });
      expect(stop.json).toEqual({ ok: true, aborted: [], dequeued: [] });
      expect(stopped).toEqual([]);
    },
    TIMEOUT,
  );
});

describe("restore and missing path (FR-P7, §8)", () => {
  it(
    "re-adding the path restores the id, settings and only the roots Remove hid",
    async () => {
      const { project, repo } = await createTestProject({
        projects: projects.service(),
        path: join(dir, "alpha"),
      });
      const before = await call("GET", `/projects/${project.id}/settings`);
      const settings = ProjectSettingsResponseSchema.parse(before.json).settings;
      const put = await call("PUT", `/projects/${project.id}/settings`, {
        requestId: "set-1",
        settings: { ...settings, driverWaveCap: 2 },
      });
      expect(put.status).toBe(200);
      const first = await createRoot(repo.path, "First");
      const second = await createRoot(repo.path, "Second");

      expect((await call("DELETE", `/projects/${project.id}`, { requestId: "rm-1" })).status).toBe(
        200,
      );
      await until(async () => (await rootIds()).length === 0);

      const readd = await call("POST", "/projects", { requestId: "add-2", path: repo.path });
      expect(readd.status).toBeLessThan(300);
      const restored = ProjectResponseSchema.parse(readd.json).project;
      expect(restored.id).toBe(project.id);
      expect(restored.removedAt).toBeUndefined();
      await until(async () => (await rootIds()).length === 2);
      expect((await rootIds()).sort()).toEqual([first, second].sort());
      for (const id of [first, second]) {
        expect(threads.projection().thread(id)?.doc.deletedAt).toBeUndefined();
      }
      const after = await call("GET", `/projects/${project.id}/settings`);
      expect(ProjectSettingsResponseSchema.parse(after.json).settings.driverWaveCap).toBe(2);
    },
    TIMEOUT,
  );

  it(
    "refuses sends while the folder is missing and accepts them once it is back",
    async () => {
      const { project, repo } = await createTestProject({
        projects: projects.service(),
        path: join(dir, "alpha"),
      });
      const root = await createRoot(repo.path, "Root");
      const send = () =>
        call("POST", `/threads/${root}/messages`, { requestId: `m-${requests++}`, text: "hi" });
      expect((await send()).status).toBe(202);

      const moved = join(dir, "moved");
      await rename(repo.path, moved);
      expect(await projects.service().pathMissing(project.id)).toBe(true);
      const refused = await send();
      expect(refused.status).toBe(409);
      const error = ApiErrorSchema.parse(refused.json).error;
      expect(error.code).toBe("conflict");
      expect(error.message).toContain(repo.path);
      const start = await call("POST", `/threads/${root}/start`, { requestId: "start-1" });
      expect(start.status).toBe(409);

      await rename(moved, repo.path);
      expect(await projects.service().pathMissing(project.id)).toBe(false);
      expect((await send()).status).toBe(202);
    },
    TIMEOUT,
  );
});
