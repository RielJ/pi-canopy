/** Loop factory FR-P3: every root belongs to a project whose path is the root's repo path. */
import { mkdtemp, realpath, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CreateRootResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import type { ThreadsFeature } from "@/features/threads/feature";
import { createTestRepo } from "@/features/threads/testing";
import type { ProjectsFeature } from "./feature";
import { createScopedThreads, createTestProject } from "./testing/create-test-project";

let dir: string;
let server: CanopyServer;
let token: string;
let threads: ThreadsFeature;
let projects: ProjectsFeature;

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

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "canopy-scope-")));
  ({ threads, projects } = createScopedThreads());
  server = await bootTestServer({ dir, features: [modelsFeature, threads, projects] });
  ({ token } = await pair(server));
});

afterEach(async () => {
  await server.close();
  await rm(dir, { recursive: true, force: true });
});

describe("roots belong to projects (FR-P3)", () => {
  it("records the project named by projectId, or found by repoPath", async () => {
    const { project, repo } = await createTestProject({
      projects: projects.service(),
      path: join(dir, "alpha"),
    });

    const named = await call("POST", "/roots", {
      requestId: "r1",
      title: "Named",
      repoPath: repo.path,
      projectId: project.id,
    });
    expect(named.status).toBe(201);
    const namedId = CreateRootResponseSchema.parse(named.json).root.id;
    expect(threads.projection().thread(namedId)?.doc.projectId).toBe(project.id);

    // A symlink to the project folder is the same path after realpath.
    const link = join(dir, "alpha-link");
    await symlink(repo.path, link);
    const found = await call("POST", "/roots", { requestId: "r2", title: "Found", repoPath: link });
    expect(found.status).toBe(201);
    const foundId = CreateRootResponseSchema.parse(found.json).root.id;
    expect(threads.projection().thread(foundId)?.doc.projectId).toBe(project.id);
    expect(projects.service().forRoot(foundId)?.id).toBe(project.id);
  });

  it("refuses an unknown projectId, a path outside the project, and a path with no project", async () => {
    const { project } = await createTestProject({
      projects: projects.service(),
      path: join(dir, "alpha"),
    });
    const other = await createTestRepo(join(dir, "beta"));

    const unknown = await call("POST", "/roots", {
      requestId: "r1",
      title: "x",
      repoPath: other.path,
      projectId: "no-such-project",
    });
    expect(unknown).toMatchObject({ status: 404, json: { error: { code: "not_found" } } });

    const outside = await call("POST", "/roots", {
      requestId: "r2",
      title: "x",
      repoPath: other.path,
      projectId: project.id,
    });
    expect(outside.status).toBe(400);
    expect(outside.json).toMatchObject({ error: { code: "bad_request" } });
    expect(JSON.stringify(outside.json)).toContain("outside project alpha");

    const none = await call("POST", "/roots", {
      requestId: "r3",
      title: "x",
      repoPath: other.path,
    });
    expect(none.status).toBe(400);
    expect(JSON.stringify(none.json)).toContain("is not a project");

    // A removed project takes no new roots.
    await projects.service().setRemoved(project.id, true);
    const removed = await call("POST", "/roots", {
      requestId: "r4",
      title: "x",
      repoPath: project.path,
      projectId: project.id,
    });
    expect(removed.status).toBe(404);
    expect(threads.projection().threads()).toHaveLength(0);
  });
});
