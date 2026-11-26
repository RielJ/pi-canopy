/**
 * File links (W10.7): `readThreadFile` resolves a path an agent wrote against a thread's tool
 * directory and reads it, read-only. Real temp git repos; no server.
 */
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FILE_AMBIGUOUS_CANDIDATES_MAX } from "@pi-canopy/shared/api/endpoints";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createFileLister } from "./file-list";
import { FILE_CONTENT_MAX_BYTES, IMAGE_PREVIEW_MAX_BYTES, readThreadFile } from "./read-file";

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

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, env: GIT_ENV, encoding: "utf8" }).trim();
}

async function put(path: string, content: string | Buffer): Promise<void> {
  await mkdir(join(repo, path, ".."), { recursive: true });
  await writeFile(join(repo, path), content);
}

function commitAll(): void {
  git("add", "-A");
  git("commit", "--quiet", "--no-gpg-sign", "-m", "files");
}

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), "pi-canopy-files-")));
  repo = join(dir, "repo");
  await mkdir(repo);
  git("init", "--quiet", "--initial-branch=main");
  await put("README.md", "hello\n");
  await put("packages/server/src/auth.ts", "export const auth = 1;\n");
  await put("maps/02-words.sexp", "(words)\n");
  await put(".gitignore", "ignored.txt\n");
  commitAll();
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

function read(path: string, extra: { protectedPaths?: readonly string[] } = {}) {
  return readThreadFile({
    dir: repo,
    path,
    lister: createFileLister(),
    protectedPaths: extra.protectedPaths ?? [],
    allowSecrets: false,
  });
}

describe("readThreadFile", () => {
  it("reads an exact repo-relative path", async () => {
    expect(await read("packages/server/src/auth.ts")).toEqual({
      kind: "ok",
      path: "packages/server/src/auth.ts",
      content: "export const auth = 1;\n",
      truncated: false,
      binary: false,
      size: 23,
    });
    expect(await read("./README.md")).toMatchObject({ kind: "ok", path: "README.md" });
  });

  it("resolves a unique suffix over tracked and untracked, not-ignored files", async () => {
    expect(await read("02-words.sexp")).toMatchObject({
      kind: "ok",
      path: "maps/02-words.sexp",
      content: "(words)\n",
    });
    expect(await read("server/src/auth.ts")).toMatchObject({ path: "packages/server/src/auth.ts" });
    await put("notes/draft.md", "untracked\n");
    await put("notes/ignored.txt", "ignored\n");
    expect(await read("draft.md")).toMatchObject({ kind: "ok", path: "notes/draft.md" });
    expect(await read("ignored.txt")).toMatchObject({ kind: "not_found" });
    // A suffix only matches whole path segments.
    expect(await read("words.sexp")).toMatchObject({ kind: "not_found" });
  });

  it("answers ambiguous with sorted candidates, at most the contract's cap", async () => {
    for (let i = 0; i < FILE_AMBIGUOUS_CANDIDATES_MAX + 5; i += 1) {
      await put(`dup/d${String(i).padStart(2, "0")}/index.ts`, `${i}\n`);
    }
    const expected = Array.from(
      { length: FILE_AMBIGUOUS_CANDIDATES_MAX },
      (_, i) => `dup/d${String(i).padStart(2, "0")}/index.ts`,
    );
    expect(await read("index.ts")).toMatchObject({ kind: "ambiguous", candidates: expected });
    expect(await read("dup/d03/index.ts")).toMatchObject({ kind: "ok", content: "3\n" });
    // An exact path wins over a longer path it is also a suffix of.
    await put("lib/util.ts", "top\n");
    await put("pkg/lib/util.ts", "nested\n");
    expect(await read("lib/util.ts")).toMatchObject({ kind: "ok", content: "top\n" });
  });

  it("accepts an absolute path inside the directory and reports it repo-relative", async () => {
    expect(await read(join(repo, "maps/02-words.sexp"))).toMatchObject({
      kind: "ok",
      path: "maps/02-words.sexp",
    });
  });

  it("refuses paths that leave the directory", async () => {
    await writeFile(join(dir, "outside.txt"), "secret\n");
    expect(await read("../outside.txt")).toMatchObject({ kind: "invalid" });
    expect(await read("maps/../../outside.txt")).toMatchObject({ kind: "invalid" });
    expect(await read(join(dir, "outside.txt"))).toMatchObject({ kind: "invalid" });
    expect(await read("/etc/hosts")).toMatchObject({ kind: "invalid" });
    expect(await read("bad\0name")).toMatchObject({ kind: "invalid" });
  });

  it("refuses a symlink that points outside, by exact path and by suffix", async () => {
    await writeFile(join(dir, "outside.txt"), "secret\n");
    await mkdir(join(repo, "links"));
    await symlink(join(dir, "outside.txt"), join(repo, "links/escape.txt"));
    commitAll();
    expect(await read("links/escape.txt")).toMatchObject({ kind: "invalid" });
    expect(await read("escape.txt")).toMatchObject({ kind: "invalid" });
    // A link that stays inside is fine.
    await symlink(join(repo, "README.md"), join(repo, "links/readme"));
    expect(await read("links/readme")).toMatchObject({ kind: "ok", content: "hello\n" });
  });

  it("refuses anything under .git and the protected config and secret paths", async () => {
    expect(await read(".git/config")).toMatchObject({ kind: "invalid" });
    expect(await read(".git")).toMatchObject({ kind: "invalid" });
    expect(await read(join(repo, ".git/HEAD"))).toMatchObject({ kind: "invalid" });
    await put("config/pi-canopy/auth-secret", "s3cret\n");
    await put("agent/auth.json", "{}\n");
    const protectedPaths = [join(repo, "config/pi-canopy"), join(repo, "agent/auth.json")];
    expect(await read("config/pi-canopy/auth-secret", { protectedPaths })).toMatchObject({
      kind: "invalid",
    });
    expect(await read("auth-secret", { protectedPaths })).toMatchObject({ kind: "invalid" });
    expect(await read("agent/auth.json", { protectedPaths })).toMatchObject({ kind: "invalid" });
    // A link to a protected path is refused too.
    await symlink(join(repo, "agent/auth.json"), join(repo, "creds"));
    expect(await read("creds", { protectedPaths })).toMatchObject({ kind: "invalid" });
  });

  it("reads a build worktree that lives inside a protected path", async () => {
    // Build worktrees sit at <dataDir>/worktrees/<root>/<name>, and dataDir is protected so the
    // viewer cannot open harness.sqlite or auth.sqlite. The thread's own directory is the user's
    // code, though: every file in a build used to come back "protected config or secret path".
    const protectedPaths = [dir];
    expect(await read("README.md", { protectedPaths })).toMatchObject({
      kind: "ok",
      content: "hello\n",
    });
    expect(await read("auth.ts", { protectedPaths })).toMatchObject({
      kind: "ok",
      path: "packages/server/src/auth.ts",
    });
    // A protected path inside the directory is still refused, and links still cannot escape.
    await put("config/pi-canopy/auth-secret", "s3cret\n");
    const nested = [dir, join(repo, "config/pi-canopy")];
    expect(await read("config/pi-canopy/auth-secret", { protectedPaths: nested })).toMatchObject({
      kind: "invalid",
    });
    await writeFile(join(dir, "harness.sqlite"), "db");
    await symlink(join(dir, "harness.sqlite"), join(repo, "db"));
    expect(await read("db", { protectedPaths })).toMatchObject({ kind: "invalid" });
  });

  it("answers not_found for a missing path or a directory", async () => {
    expect(await read("nope/missing.ts")).toMatchObject({ kind: "not_found" });
    expect(await read("maps")).toMatchObject({ kind: "not_found" });
    expect(await read(join(repo, "missing.ts"))).toMatchObject({ kind: "not_found" });
  });

  it("cuts text at 512 KB and marks binary files with no content", async () => {
    const big = "a".repeat(FILE_CONTENT_MAX_BYTES + 10);
    await put("big.txt", big);
    const cut = await read("big.txt");
    expect(cut).toMatchObject({
      kind: "ok",
      content: "a".repeat(FILE_CONTENT_MAX_BYTES),
      truncated: true,
      size: FILE_CONTENT_MAX_BYTES + 10,
    });
    // A multi-byte character split by the cut is dropped, not mangled.
    await put("wide.txt", `${"a".repeat(FILE_CONTENT_MAX_BYTES - 1)}é tail`);
    expect(await read("wide.txt")).toMatchObject({
      kind: "ok",
      content: "a".repeat(FILE_CONTENT_MAX_BYTES - 1),
      truncated: true,
    });
    await put("blob.bin", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]));
    expect(await read("blob.bin")).toEqual({
      kind: "ok",
      path: "blob.bin",
      content: "",
      truncated: false,
      binary: true,
      size: 7,
    });
  });

  it("carries an image file's bytes for a preview, up to the image cap", async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]);
    await put("logo.PNG", png);
    expect(await read("logo.PNG")).toEqual({
      kind: "ok",
      path: "logo.PNG",
      content: "",
      truncated: false,
      binary: true,
      size: 7,
      image: { mimeType: "image/png", data: png.toString("base64") },
    });
    // Past 512 KB: still whole, so it previews.
    const photo = Buffer.alloc(FILE_CONTENT_MAX_BYTES * 2, 1);
    await put("photo.jpg", photo);
    expect(await read("photo.jpg")).toMatchObject({
      image: { mimeType: "image/jpeg", data: photo.toString("base64") },
    });
    // Past the cap: no preview, only the size.
    await put("huge.webp", Buffer.alloc(IMAGE_PREVIEW_MAX_BYTES + 1, 0));
    const huge = await read("huge.webp");
    expect(huge).toMatchObject({ kind: "ok", binary: true, size: IMAGE_PREVIEW_MAX_BYTES + 1 });
    expect(huge).not.toHaveProperty("image");
  });

  it("previews an SVG and still shows its text, cut at 512 KB", async () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"/>';
    await put("icon.svg", svg);
    expect(await read("icon.svg")).toMatchObject({
      content: svg,
      binary: false,
      image: { mimeType: "image/svg+xml", data: Buffer.from(svg).toString("base64") },
    });
  });
});

describe("createFileLister", () => {
  it("caches a directory's listing for a few seconds, keyed by HEAD", async () => {
    let now = 1_000;
    const lister = createFileLister({ ttlMs: 5_000, now: () => now });
    const first = await lister.list(repo);
    expect(first).toContain("maps/02-words.sexp");
    await put("late.md", "late\n");
    expect(await lister.list(repo)).not.toContain("late.md");
    // A new HEAD is a new key.
    commitAll();
    expect(await lister.list(repo)).toContain("late.md");
    await put("later.md", "later\n");
    expect(await lister.list(repo)).not.toContain("later.md");
    now += 5_001;
    expect(await lister.list(repo)).toContain("later.md");
  });

  it("lists nothing outside a git repo", async () => {
    const plain = join(dir, "plain");
    await mkdir(plain);
    expect(await createFileLister().list(plain)).toEqual([]);
  });
});
