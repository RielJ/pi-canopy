/** F28: roots from before projects get the project whose path contains their repo path. */
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CreateRootResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { RequestIdSchema } from "@pi-canopy/shared/api/request-id";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { createThreadsFeature, type ThreadsFeature } from "@/features/threads/feature";
import { createTestRepo } from "@/features/threads/testing";
import { createProjectsFeature, type ProjectsFeature } from "./feature";
import { legacyRootAssignments } from "./legacy-roots";
import { createScopedThreads, createTestProject } from "./testing/create-test-project";

describe("legacyRootAssignments", () => {
  const project = (id: string, path: string) => ({ id, path });

  it("picks the longest project path that contains the repo path", () => {
    const assigned = legacyRootAssignments({
      roots: [
        { id: "1", repoPath: "/w/a" },
        { id: "2", repoPath: "/w/a/x" },
        { id: "3", repoPath: "/w/a/b" },
        { id: "4", repoPath: "/w/a/b/c" },
        { id: "5", repoPath: "/w/ab" },
        { id: "6", repoPath: "/z" },
      ],
      projects: [project("outer", "/w/a"), project("inner", "/w/a/b")],
    });
    expect(Object.fromEntries(assigned)).toEqual({
      "1": "outer",
      "2": "outer",
      "3": "inner",
      "4": "inner",
    });
  });
});

describe("legacy roots migration (F28)", () => {
  let dir: string;
  let server: CanopyServer | undefined;
  let lines: { msg?: string; assigned?: number }[];

  beforeEach(async () => {
    dir = await realpath(await mkdtemp(join(tmpdir(), "canopy-legacy-")));
    lines = [];
  });

  afterEach(async () => {
    await server?.close();
    server = undefined;
    await rm(dir, { recursive: true, force: true });
  });

  async function boot(features: { threads: ThreadsFeature; projects: ProjectsFeature }) {
    const log = pino({ level: "info" }, { write: (line: string) => lines.push(JSON.parse(line)) });
    server = await bootTestServer({
      dir,
      log,
      features: [modelsFeature, features.projects, features.threads, features.projects.legacyRoots],
    });
    const { token } = await pair(server);
    return { server, token };
  }

  async function createRoot(
    { server, token }: { server: CanopyServer; token: string },
    title: string,
    repoPath: string,
  ): Promise<string> {
    const res = await server.app.request(`${TEST_ORIGIN}/api/roots`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        origin: TEST_ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ requestId: `root-${title}`, title, repoPath }),
    });
    expect(res.status).toBe(201);
    return CreateRootResponseSchema.parse(await res.json()).root.id;
  }

  const migrationLines = () => lines.filter((line) => line.msg === "assigned legacy roots");

  it("assigns each root to the project that contains its repo, once, at startup", async () => {
    // A server from before projects scoped roots: roots carry no projectId.
    const legacyThreads = createThreadsFeature();
    const legacy = {
      threads: legacyThreads,
      projects: createProjectsFeature({ threads: legacyThreads }),
    };
    const first = await boot(legacy);
    const { project: alpha, repo: alphaRepo } = await createTestProject({
      projects: legacy.projects.service(),
      path: join(dir, "alpha"),
    });
    const { project: beta, repo: betaRepo } = await createTestProject({
      projects: legacy.projects.service(),
      path: join(dir, "beta"),
    });
    const nested = await createTestRepo(join(alphaRepo.path, "nested"));
    const outside = await createTestRepo(join(dir, "gamma"));
    const ids = {
      alpha: await createRoot(first, "alpha", alphaRepo.path),
      nested: await createRoot(first, "nested", nested.path),
      beta: await createRoot(first, "beta", betaRepo.path),
      outside: await createRoot(first, "outside", outside.path),
    };
    for (const id of Object.values(ids)) {
      expect(legacyThreads.projection().thread(id)?.doc.projectId).toBeUndefined();
    }
    await first.server.close();
    lines = [];

    // The upgraded server assigns them at startup.
    const upgraded = createScopedThreads();
    await boot(upgraded);
    expect(await upgraded.projects.legacyRootsAssigned()).toBe(3);
    const projectOf = (id: string) => upgraded.threads.projection().thread(id)?.doc.projectId;
    expect(projectOf(ids.alpha)).toBe(alpha.id);
    expect(projectOf(ids.nested)).toBe(alpha.id);
    expect(projectOf(ids.beta)).toBe(beta.id);
    expect(projectOf(ids.outside)).toBeUndefined();
    expect(migrationLines()).toEqual([expect.objectContaining({ assigned: 3 })]);

    // Adding the project that contains the last legacy root assigns it.
    const gamma = await upgraded.projects.service().add({
      requestId: RequestIdSchema.parse("add-gamma"),
      path: outside.path,
    });
    if (gamma.kind !== "ok") throw new Error(gamma.message);
    expect(projectOf(ids.outside)).toBe(gamma.project.id);
    await server?.close();

    // Idempotent: a second start finds nothing to assign.
    lines = [];
    const again = createScopedThreads();
    await boot(again);
    expect(await again.projects.legacyRootsAssigned()).toBe(0);
    expect(again.threads.projection().thread(ids.nested)?.doc.projectId).toBe(alpha.id);
    expect(migrationLines()).toEqual([expect.objectContaining({ assigned: 0 })]);
  });
});
