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
import { FILE_CONTENT_MAX_BYTES } from "./read-file";
import { TEST_GIT_ENV } from "@/lib/git/test-git-env";

const GIT_ENV = TEST_GIT_ENV;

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

/**
 * The root thread as a build thread on branch `canopy/build`, whose one commit changes README.md,
 * adds files (one secret, one binary, one image, one past the size cap) and deletes
 * src/b/index.ts.
 */
async function bootWithBuild() {
  const booted = await boot();
  const worktree = join(dir, "worktree");
  const startSha = git(repo, "rev-parse", "HEAD");
  git(repo, "worktree", "add", "--quiet", "-b", "canopy/build", worktree);
  await mkdir(join(worktree, "src/new"), { recursive: true });
  await writeFile(join(worktree, "README.md"), "built\n");
  await writeFile(join(worktree, "src/new/only-on-branch.ts"), "branch only\n");
  await writeFile(join(worktree, "src/new/index.ts"), "new\n");
  await writeFile(join(worktree, "server.pem"), "-----BEGIN-----\n");
  await writeFile(join(worktree, "logo.bin"), Buffer.from([1, 0, 2, 3]));
  // Past the text cap, so the branch reader must read an image further than text.
  await writeFile(join(worktree, "shot.png"), Buffer.alloc(FILE_CONTENT_MAX_BYTES + 10, 7));
  await writeFile(join(worktree, "big.txt"), "x".repeat(FILE_CONTENT_MAX_BYTES + 10));
  await rm(join(worktree, "src/b/index.ts"));
  git(worktree, "add", "-A");
  git(worktree, "commit", "--quiet", "--no-gpg-sign", "-m", "build");
  await booted.server.harness.commit(async (tx) => {
    const seed = booted.threads.projection().thread(booted.rootId)?.doc;
    if (seed === undefined) throw new Error("root not projected");
    const row = await tx.doc(ThreadDocs, booted.rootId, seed);
    row.build = { branch: "canopy/build", worktree, startSha };
  }, BACKGROUND_CONTEXT);
  return { ...booted, worktree };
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

  it("reads from the build worktree while it exists, then its branch, then the root", async () => {
    const { get, rootId, worktree } = await bootWithBuild();
    await writeFile(join(worktree, "README.md"), "uncommitted in the build\n");

    const res = await get(file(rootId, "README.md"));
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ content: "uncommitted in the build\n", source: "worktree" });

    git(repo, "worktree", "remove", "--force", worktree);
    const fromBranch = await get(file(rootId, "README.md"));
    expect(fromBranch.json).toMatchObject({ content: "built\n", source: "branch" });

    git(repo, "branch", "-D", "canopy/build");
    const fromRoot = await get(file(rootId, "README.md"));
    expect(fromRoot.json).toMatchObject({ content: "hello\n", source: "root" });
  });

  it("reads an absolute path in the root's checkout for a build thread, with the same refusals", async () => {
    const { get, rootId, worktree } = await bootWithBuild();
    // An agent's notes in the checkout, e.g. a gitignored `.pi/plans/` the worktree lacks.
    await mkdir(join(repo, ".pi/plans"), { recursive: true });
    await writeFile(join(repo, ".pi/plans/report.md"), "notes\n");
    await writeFile(join(repo, "server.pem"), "-----BEGIN-----\n");

    const res = await get(file(rootId, join(repo, ".pi/plans/report.md")));
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({
      path: ".pi/plans/report.md",
      content: "notes\n",
      source: "repo",
    });
    // A worktree path still reads the worktree, and the checkout's README stays the root's.
    expect((await get(file(rootId, join(worktree, "README.md")))).json).toMatchObject({
      content: "built\n",
      source: "worktree",
    });
    expect((await get(file(rootId, join(repo, "README.md")))).json).toMatchObject({
      content: "hello\n",
      source: "repo",
    });
    expect((await get(file(rootId, join(repo, "server.pem")))).status).toBe(403);
    expect((await get(file(rootId, join(repo, ".git/HEAD")))).status).toBe(400);
    expect((await get(file(rootId, join(dir, "elsewhere.md")))).status).toBe(400);

    // Once retired (worktree gone), the checkout path still reads the checkout.
    git(repo, "worktree", "remove", "--force", worktree);
    expect((await get(file(rootId, join(repo, ".pi/plans/report.md")))).json).toMatchObject({
      content: "notes\n",
      source: "repo",
    });
  });

  describe("a retired build thread (worktree removed, branch kept)", () => {
    async function retired() {
      const booted = await bootWithBuild();
      git(repo, "worktree", "remove", "--force", booted.worktree);
      return booted;
    }

    it("resolves exact paths, suffixes and absolute worktree paths from the branch", async () => {
      const { get, rootId, worktree } = await retired();
      const exact = await get(file(rootId, "src/new/only-on-branch.ts"));
      expect(exact.status).toBe(200);
      expect(FileViewSchema.parse(exact.json)).toEqual({
        path: "src/new/only-on-branch.ts",
        content: "branch only\n",
        truncated: false,
        binary: false,
        size: 12,
        source: "branch",
      });
      expect((await get(file(rootId, "only-on-branch.ts"))).json).toMatchObject({
        path: "src/new/only-on-branch.ts",
        source: "branch",
      });
      expect(
        (await get(file(rootId, join(worktree, "src/new/only-on-branch.ts")))).json,
      ).toMatchObject({ path: "src/new/only-on-branch.ts", source: "branch" });
      // Files deleted on the branch are gone, even though the root still has them.
      expect((await get(file(rootId, "src/b/index.ts"))).status).toBe(404);
    });

    it("answers ambiguous, not_found, invalid and secret like the disk reader", async () => {
      const { get, rootId } = await retired();
      const both = await get(file(rootId, "index.ts"));
      expect(both.status).toBe(409);
      expect(ApiErrorSchema.parse(both.json).error).toMatchObject({
        code: "ambiguous",
        candidates: ["src/a/index.ts", "src/new/index.ts"],
      });
      expect((await get(file(rootId, "nope.ts"))).status).toBe(404);
      for (const path of ["../outside.txt", ".git/config", "/etc/hosts"]) {
        const res = await get(file(rootId, path));
        expect(res.status).toBe(400);
        expect(ApiErrorSchema.parse(res.json).error.code).toBe("invalid");
      }
      const secret = await get(file(rootId, "server.pem"));
      expect(secret.status).toBe(403);
      expect(ApiErrorSchema.parse(secret.json).error.code).toBe("secret");
    });

    it("marks binary blobs and truncates large text", async () => {
      const { get, rootId } = await retired();
      expect((await get(file(rootId, "logo.bin"))).json).toMatchObject({
        binary: true,
        content: "",
        size: 4,
        source: "branch",
      });
      const big = FileViewSchema.parse((await get(file(rootId, "big.txt"))).json);
      expect(big.truncated).toBe(true);
      expect(big.size).toBe(FILE_CONTENT_MAX_BYTES + 10);
      expect(big.content).toHaveLength(FILE_CONTENT_MAX_BYTES);
    });

    it("carries a whole image from the branch for a preview", async () => {
      const { get, rootId } = await retired();
      const shot = FileViewSchema.parse((await get(file(rootId, "shot.png"))).json);
      expect(shot.source).toBe("branch");
      expect(shot.image?.mimeType).toBe("image/png");
      expect(Buffer.from(shot.image?.data ?? "", "base64")).toEqual(
        Buffer.alloc(FILE_CONTENT_MAX_BYTES + 10, 7),
      );
    });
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
