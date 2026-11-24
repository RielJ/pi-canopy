import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ImproveStateResponseSchema } from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { serverPathsFor } from "@/app/config";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { createThreadsFeature } from "@/features/threads/feature";
import { createImproveFeature } from "./feature";
import { resolveImproveRepoPath, saveImproveRepoPath } from "./improve-config";

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

async function gitRepo(path: string): Promise<string> {
  await mkdir(path, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: path, env: GIT_ENV });
  git("init", "--quiet", "--initial-branch=main");
  await writeFile(join(path, "README.md"), "hi\n");
  git("add", "-A");
  git("commit", "--quiet", "-m", "initial");
  return realpath(path);
}

let dir: string;
let configJson: string;
/** A directory outside any git checkout. */
let plainDir: string;

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "improve-config-")));
  configJson = serverPathsFor({
    dataDir: join(dir, "data"),
    configDir: join(dir, "config"),
  }).configJson;
  plainDir = join(dir, "plain");
  await mkdir(plainDir);
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("resolveImproveRepoPath", () => {
  it("uses improve.repoPath from config.json first", async () => {
    const source = await gitRepo(join(dir, "source"));
    await mkdir(join(dir, "config"), { recursive: true });
    await writeFile(configJson, JSON.stringify({ improve: { repoPath: "/somewhere/else" } }));
    expect(await resolveImproveRepoPath({ configJson, sourceDir: source })).toBe("/somewhere/else");
  });

  it("falls back to the git top level of the source dir", async () => {
    const source = await gitRepo(join(dir, "source"));
    await mkdir(join(source, "src", "deep"), { recursive: true });
    expect(
      await resolveImproveRepoPath({ configJson, sourceDir: join(source, "src", "deep") }),
    ).toBe(source);
  });

  it("is null with no config key and no checkout", async () => {
    expect(await resolveImproveRepoPath({ configJson, sourceDir: plainDir })).toBeNull();
  });
});

describe("saveImproveRepoPath", () => {
  it("sets improve.repoPath and keeps every other key", async () => {
    await mkdir(join(dir, "config"), { recursive: true });
    await writeFile(
      configJson,
      JSON.stringify({ port: 7421, improve: { other: true, repoPath: "/old" }, files: { a: 1 } }),
    );
    await saveImproveRepoPath({ configJson, repoPath: "/new" });
    expect(JSON.parse(await readFile(configJson, "utf8"))).toEqual({
      port: 7421,
      improve: { other: true, repoPath: "/new" },
      files: { a: 1 },
    });
  });

  it("creates config.json when it is missing", async () => {
    await saveImproveRepoPath({ configJson, repoPath: "/new" });
    expect(JSON.parse(await readFile(configJson, "utf8"))).toEqual({
      improve: { repoPath: "/new" },
    });
  });
});

describe("GET /improve and PUT /improve/config", () => {
  let server: CanopyServer;
  let token: string;

  beforeEach(async () => {
    const threads = createThreadsFeature();
    server = await bootTestServer({
      dir,
      features: [
        modelsFeature,
        threads,
        createImproveFeature({
          threads,
          runs: {
            send: () => {
              throw new Error("no sends in config tests");
            },
          },
          sourceDir: plainDir,
        }),
      ],
    });
    ({ token } = await pair(server));
  });

  afterEach(async () => {
    await server.close();
  });

  async function call(method: string, body?: unknown): Promise<{ status: number; json: unknown }> {
    const res = await server.app.request(
      `${TEST_ORIGIN}/api/improve${body === undefined ? "" : "/config"}`,
      {
        method,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
    );
    return { status: res.status, json: await res.json() };
  }

  it("reports no repo path and no root when neither is set", async () => {
    const res = await call("GET");
    expect(res).toEqual({ status: 200, json: { repoPath: null, rootId: null } });
  });

  it("saves a valid repo path to config.json, keeping other keys", async () => {
    const repo = await gitRepo(join(dir, "repo"));
    await mkdir(join(dir, "config"), { recursive: true });
    await writeFile(configJson, JSON.stringify({ maxConcurrentBuilds: 2 }));
    const res = await call("PUT", { requestId: "cfg-1", repoPath: repo });
    expect(res.status).toBe(200);
    expect(ImproveStateResponseSchema.parse(res.json)).toEqual({ repoPath: repo, rootId: null });
    expect(JSON.parse(await readFile(configJson, "utf8"))).toEqual({
      maxConcurrentBuilds: 2,
      improve: { repoPath: repo },
    });
    expect((await call("GET")).json).toEqual({ repoPath: repo, rootId: null });
  });

  it.each([
    ["a relative path", "relative/path", "repoPath must be absolute"],
    ["a path with no .git", "/nonexistent-improve-path", "has no .git"],
  ])("refuses %s with repo_invalid, like POST /roots", async (_name, repoPath, message) => {
    const res = await call("PUT", { requestId: "cfg-2", repoPath });
    expect(res.status).toBe(400);
    expect(res.json).toMatchObject({ error: { code: "repo_invalid" } });
    expect(JSON.stringify(res.json)).toContain(message);
    expect((await call("GET")).json).toEqual({ repoPath: null, rootId: null });
  });
});
