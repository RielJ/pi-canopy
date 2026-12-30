/** Overview, diff and files over HTTP, on a real git repo and the fake harness. */
import { existsSync } from "node:fs";
import { mkdir, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  DiffViewSchema,
  FileViewSchema,
  ThreadOverviewSchema,
} from "@pi-canopy/shared/side-panel/side-panel";
import { afterEach, describe, expect, it } from "vitest";
import {
  createRouteFixture,
  errorOf,
  eventually,
  HOLD,
  report,
  type RouteFixture,
  turn,
} from "../../__tests__/route-testing";
import type { NewThread } from "../../records/thread-records";
import { folderDiff, NOT_SHOWN } from "../work-diff";

let fx: RouteFixture;
afterEach(() => fx.close());

async function started(id: string, fields: Partial<NewThread> = {}): Promise<string> {
  fx.child(id, fields);
  fx.fake.script([turn({ kind: "text", text: "On it." }, HOLD)]);
  expect((await fx.write("POST", `/threads/${id}/start`)).status).toBe(200);
  await eventually(() => expect(fx.messages(id)).toHaveLength(1));
  return fx.thread(id).worktreePath ?? fx.repo.path;
}

const drop = async (id: string) =>
  expect((await fx.write("POST", `/threads/${id}/drop`)).status).toBe(200);

async function patchOf(id: string): Promise<string> {
  const { status, json } = await fx.call("GET", `/threads/${id}/diff`);
  expect(status).toBe(200);
  return DiffViewSchema.parse(json).patch;
}

const file = (id: string, path: string) =>
  fx.call("GET", `/threads/${id}/files?path=${encodeURIComponent(path)}`);

async function read(id: string, path: string) {
  const { status, json } = await file(id, path);
  expect(status).toBe(200);
  return FileViewSchema.parse(json);
}

describe("diff", () => {
  it("shows an edit of the same size in the second the index was written", async () => {
    fx = await createRouteFixture();
    const { path } = fx.repo;
    // Git also compares the change time, which a test cannot set.
    fx.repo.git("config", "core.trustctime", "false");
    const readme = join(path, "README.md");
    const at = 1_700_000_000;
    await writeFile(readme, "one\n");
    await utimes(readme, at, at);
    fx.repo.git("add", "README.md");
    fx.repo.git("commit", "--allow-empty", "-m", "one");
    await writeFile(readme, "two\n");
    await utimes(readme, at, at);
    await utimes(join(path, ".git", "index"), at, at);
    const baseSha = fx.repo.git("rev-parse", "HEAD").trim();
    expect(await folderDiff({ path, baseSha })).toEqual({
      kind: "ok",
      patch: expect.stringContaining("-one\n+two\n"),
    });
  });

  it("shows committed, changed and new files, and the same from the branch later", async () => {
    fx = await createRouteFixture();
    const path = await started("a");
    await writeFile(join(path, "README.md"), "two\n");
    await writeFile(join(path, "new.txt"), "new\n");
    await writeFile(join(path, ".env"), "TOKEN=hunter2\n");
    const patch = await patchOf("a");
    expect(patch).toContain("-one\n+two\n");
    expect(patch).toContain("+++ b/new.txt\n@@ -0,0 +1 @@\n+new\n");
    expect(patch).not.toContain("hunter2");
    expect(patch).toContain(`+++ b/${NOT_SHOWN}`);
    expect(patch).toContain("+  .env\n");
    // Asking changes nothing in the folder: new.txt is not even marked as to be added.
    expect(fx.repo.git("-C", path, "status", "--porcelain")).toContain("?? new.txt\n");
    const branch = fx.repo.git("-C", path, "branch", "--show-current").trim();

    await drop("a");
    expect(existsSync(path)).toBe(false);
    expect(await patchOf("a")).toBe(patch);
    fx.repo.git("branch", "-D", branch);
    expect((await fx.call("GET", "/threads/a/diff")).status).toBe(404);
  });

  it("sends an unchanged diff only once", async () => {
    fx = await createRouteFixture();
    const path = await started("a");
    await writeFile(join(path, "new.txt"), "new\n");
    const ask = (etag?: string) =>
      fx.request("/threads/a/diff", {
        headers: etag === undefined ? {} : { "If-None-Match": etag },
      });
    const first = await ask();
    expect(first.headers.get("Cache-Control")).toBe("private, no-cache");
    const etag = first.headers.get("ETag") ?? "";
    expect(etag).not.toBe("");
    const same = await ask(etag);
    expect(same.status).toBe(304);
    expect(await same.text()).toBe("");
    await writeFile(join(path, "new.txt"), "newer\n");
    expect((await ask(etag)).status).toBe(200);
  });

  it("is empty for a node without a worktree of its own", async () => {
    fx = await createRouteFixture();
    await started("talk", { mode: "discuss", role: "discuss" });
    fx.child("draft", { dependsOn: ["talk"] });
    expect(await patchOf("talk")).toBe("");
    expect(await patchOf("draft")).toBe("");
    expect(await patchOf(fx.headId)).toBe("");
    expect((await fx.call("GET", "/threads/nope/diff")).status).toBe(404);
  });

  it("cuts a large diff between files and names the ones left out", async () => {
    fx = await createRouteFixture();
    const path = await started("a");
    for (const name of ["a.txt", "b.txt", "c.txt"]) {
      await writeFile(join(path, name), `${name}\n`.repeat(100));
    }
    const baseSha = fx.repo.git("rev-parse", "HEAD").trim();
    const cut = await folderDiff({ path, baseSha, maxBytes: 1500 });
    if (cut.kind !== "ok") throw new Error(cut.message);
    expect(cut.patch.match(/^diff --git .*$/gm)).toEqual([
      "diff --git a/a.txt b/a.txt",
      `diff --git a/${NOT_SHOWN} b/${NOT_SHOWN}`,
    ]);
    expect(cut.patch).toContain("+  b.txt\n+  c.txt\n");
    expect(cut.patch.match(/^\+a\.txt$/gm)).toHaveLength(100);
  });
});

describe("files", () => {
  it("reads the worktree, then the branch, then the repo", async () => {
    fx = await createRouteFixture();
    const path = await started("a");
    await mkdir(join(path, "src"));
    await writeFile(join(path, "src/new.txt"), "new\n");
    expect(await read("a", "src/new.txt")).toMatchObject({ content: "new\n", source: "worktree" });
    expect(await read("a", join(path, "src/new.txt"))).toMatchObject({ path: "src/new.txt" });
    expect(await read(fx.headId, "README.md")).toMatchObject({ content: "one\n", source: "repo" });
    await drop("a");
    expect(await read("a", "src/new.txt")).toMatchObject({ content: "new\n", source: "branch" });
    expect((await file("a", "gone.txt")).status).toBe(404);
  });

  it("opens secret files only when config.json allows it", async () => {
    fx = await createRouteFixture();
    const path = await started("a");
    await writeFile(join(path, ".env"), "TOKEN=1\n");
    const configJson = join(fx.dir, "config", "config.json");
    for (const text of ["{", '{"files":{"allowSecrets":"yes"}}', '{"files":{}}']) {
      await writeFile(configJson, text);
      expect((await file("a", ".env")).status).toBe(403);
    }
    await writeFile(configJson, '{"files":{"allowSecrets":true}}');
    expect(await read("a", ".env")).toMatchObject({ content: "TOKEN=1\n", source: "worktree" });
    await drop("a");
    expect(await read("a", ".env")).toMatchObject({ content: "TOKEN=1\n", source: "branch" });
  });

  it("refuses what is outside the folder, and secret files", async () => {
    fx = await createRouteFixture();
    const path = await started("a");
    await writeFile(join(fx.dir, "outside.txt"), "outside\n");
    await symlink(join(fx.dir, "outside.txt"), join(path, "link.txt"));
    await writeFile(join(path, ".env"), "TOKEN=1\n");
    await symlink(".env", join(path, "env.txt"));
    const refused = async (asked: string) => {
      const { status, json } = await file("a", asked);
      return [status, errorOf(json).code];
    };
    const check = async () => {
      expect(await refused("../../outside.txt")).toEqual([400, "invalid"]);
      expect(await refused(join(fx.dir, "outside.txt"))).toEqual([400, "invalid"]);
      expect(await refused(".git/config")).toEqual([400, "invalid"]);
      expect(await refused(".env")).toEqual([403, "secret"]);
    };
    await check();
    expect(await refused("link.txt")).toEqual([400, "invalid"]);
    expect(await refused("env.txt")).toEqual([403, "secret"]);
    await drop("a");
    await check();
    // On a branch a link is only its target's name.
    expect((await read("a", "link.txt")).content).not.toContain("outside\n");
  });
});

describe("overview", () => {
  it("adds up the transcript and leaves the rest empty", async () => {
    fx = await createRouteFixture();
    fx.child("a", { owns: ["src/"] });
    const usage = { model: "m", input: 10, output: 5, cacheRead: 3, cacheWrite: null };
    fx.fake.script([{ steps: [{ kind: "text", text: "Hi." }, report], usage }]);
    await fx.write("POST", "/threads/a/start");
    await eventually(() => expect(fx.thread("a").lifecycle).toBe("completed"));
    const { json } = await fx.call("GET", "/threads/a/overview");
    const overview = ThreadOverviewSchema.parse(json);
    expect(overview).toMatchObject({
      context: null,
      usage: { input: 10, output: 5, cacheRead: 3, cacheWrite: null, cost: null },
      toolCalls: [{ name: "report", count: 1 }],
      turns: 1,
      owns: ["src/"],
      todos: null,
      access: { kind: "shell", run: "build" },
    });
    expect(overview.lastRunAt).not.toBeNull();
  });

  it("has no usage and no runs for a draft", async () => {
    fx = await createRouteFixture();
    await started("a", { mode: "discuss", role: "discuss" });
    fx.child("b", { dependsOn: ["a"] });
    const { json } = await fx.call("GET", "/threads/b/overview");
    expect(json).toMatchObject({ usage: null, turns: 0, workingMs: 0, lastRunAt: null });
    expect((await fx.call("GET", "/threads/nope/overview")).status).toBe(404);
  });
});
