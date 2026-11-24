/**
 * `GET /threads/:id/files` (W10.7) through a real server and Harness on temp SQLite: the tool
 * directory is the build worktree when the thread has one on disk, else the root's repo, and each
 * refusal maps to the contract's error codes.
 */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import {
  ApiErrorSchema,
  CreateRootResponseSchema,
  FileViewSchema,
} from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CanopyServer } from "@/app/create-server";
import { modelsFeature } from "@/app/models-feature";
import { bootTestServer, pair, TEST_ORIGIN } from "@/app/testing";
import { createThreadsFeature } from "@/features/threads/feature";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { createFilesFeature } from "./feature";

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@example.com",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@example.com",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

let dir: string;
let repo: string;
const open: CanopyServer[] = [];

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" }).trim();
}

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "pi-canopy-files-route-")));
  repo = join(dir, "repo");
  await mkdir(join(repo, "src/a"), { recursive: true });
  await mkdir(join(repo, "src/b"), { recursive: true });
  git(repo, "init", "--quiet", "--initial-branch=main");
  await writeFile(join(repo, "README.md"), "hello\n");
  await writeFile(join(repo, "src/a/index.ts"), "a\n");
  await writeFile(join(repo, "src/b/index.ts"), "b\n");
  git(repo, "add", "-A");
  git(repo, "commit", "--quiet", "--no-gpg-sign", "-m", "init");
});

afterEach(async () => {
  for (const server of open.splice(0)) await server.close();
  await rm(dir, { recursive: true, force: true });
});

async function boot() {
  const threads = createThreadsFeature();
  const server = await bootTestServer({
    dir,
    features: [modelsFeature, threads, createFilesFeature({ threads })],
  });
  open.push(server);
  const { token } = await pair(server);
  const get = async (path: string) => {
    const res = await server.app.request(`${TEST_ORIGIN}/api${path}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    return { status: res.status, json: await res.json() };
  };
  const created = await server.app.request(`${TEST_ORIGIN}/api/roots`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ requestId: "files-root", title: "Files", repoPath: repo }),
  });
  expect(created.status).toBe(201);
  const rootId = CreateRootResponseSchema.parse(await created.json()).root.id;
  return { server, threads, get, rootId };
}

const file = (rootId: string, path: string) =>
  `/threads/${rootId}/files?path=${encodeURIComponent(path)}`;

describe("GET /threads/:id/files", () => {
  it("reads from the root's repo when the thread has no build worktree", async () => {
    const { get, rootId } = await boot();
    const res = await get(file(rootId, "README.md"));
    expect(res.status).toBe(200);
    expect(FileViewSchema.parse(res.json)).toEqual({
      path: "README.md",
      content: "hello\n",
      truncated: false,
      binary: false,
      size: 6,
      source: "repo",
    });
  });

  it("reads from the build worktree while it exists, else falls back to the repo", async () => {
    const { server, threads, get, rootId } = await boot();
    const worktree = join(dir, "worktree");
    git(repo, "worktree", "add", "--quiet", "-b", "canopy/build", worktree);
    await writeFile(join(worktree, "README.md"), "changed in the build\n");
    await server.harness.commit(async (tx) => {
      const seed = threads.projection().thread(rootId)?.doc;
      if (seed === undefined) throw new Error("root not projected");
      const row = await tx.doc(ThreadDocs, rootId, seed);
      row.build = { branch: "canopy/build", worktree, startSha: git(repo, "rev-parse", "HEAD") };
    }, BACKGROUND_CONTEXT);

    const res = await get(file(rootId, "README.md"));
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ content: "changed in the build\n", source: "worktree" });

    git(repo, "worktree", "remove", "--force", worktree);
    const after = await get(file(rootId, "README.md"));
    expect(after.json).toMatchObject({ content: "hello\n", source: "repo" });
  });

  it("maps refusals to invalid, not_found and ambiguous with candidates", async () => {
    const { get, rootId } = await boot();
    const escape = await get(file(rootId, "../outside.txt"));
    expect(escape.status).toBe(400);
    expect(ApiErrorSchema.parse(escape.json).error.code).toBe("invalid");
    const gitDir = await get(file(rootId, ".git/config"));
    expect(gitDir.status).toBe(400);
    expect(ApiErrorSchema.parse(gitDir.json).error.code).toBe("invalid");

    const missing = await get(file(rootId, "nope.ts"));
    expect(missing.status).toBe(404);
    expect(ApiErrorSchema.parse(missing.json).error.code).toBe("not_found");

    const both = await get(file(rootId, "index.ts"));
    expect(both.status).toBe(409);
    expect(ApiErrorSchema.parse(both.json).error).toMatchObject({
      code: "ambiguous",
      candidates: ["src/a/index.ts", "src/b/index.ts"],
    });
  });

  it("answers 403 secret for secret files at any depth, but reads id_*.pub", async () => {
    const secrets = [".env", "src/a/.env.local", "certs/server.pem", "tls.key", "id_ed25519"];
    for (const path of [...secrets, "keys/id_rsa.pub"]) {
      await mkdir(join(repo, path, ".."), { recursive: true });
      await writeFile(join(repo, path), "s3cret\n");
    }
    const { get, rootId } = await boot();
    const codes = await Promise.all(
      secrets.map(async (path) => {
        const res = await get(file(rootId, path));
        return [path, res.status, ApiErrorSchema.parse(res.json).error.code] as const;
      }),
    );
    expect(codes).toEqual(secrets.map((path) => [path, 403, "secret"]));
    // Suffix matching resolves first, then the check runs on the resolved path.
    expect((await get(file(rootId, "server.pem"))).status).toBe(403);
    const pub = await get(file(rootId, "id_rsa.pub"));
    expect(pub.status).toBe(200);
    expect(pub.json).toMatchObject({ path: "keys/id_rsa.pub", content: "s3cret\n" });
  });

  it("refuses a link whose target is a secret file", async () => {
    await writeFile(join(repo, ".env"), "TOKEN=x\n");
    git(repo, "config", "core.symlinks", "true");
    await symlink(".env", join(repo, "notes.txt"));
    const { get, rootId } = await boot();
    const res = await get(file(rootId, "notes.txt"));
    expect(res.status).toBe(403);
    expect(ApiErrorSchema.parse(res.json).error.code).toBe("secret");
  });

  it("reads secret files when config.json files.allowSecrets is true", async () => {
    await writeFile(join(repo, ".env"), "TOKEN=x\n");
    await mkdir(join(dir, "config"), { recursive: true });
    await writeFile(
      join(dir, "config", "config.json"),
      JSON.stringify({ files: { allowSecrets: true } }),
    );
    const { get, rootId } = await boot();
    const res = await get(file(rootId, ".env"));
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ path: ".env", content: "TOKEN=x\n" });
  });

  it("answers 404 for an unknown thread and 400 for an empty path", async () => {
    const { get, rootId } = await boot();
    expect((await get(file("no-such-thread", "README.md"))).status).toBe(404);
    const empty = await get(`/threads/${rootId}/files?path=`);
    expect(empty.status).toBe(400);
    expect(ApiErrorSchema.parse(empty.json).error.code).toBe("bad_request");
  });
});
