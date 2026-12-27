/**
 * Core's disk and git under the rules of shared's `work-folders.ts`, on real repositories. The
 * host's `work-folder-disk.test.ts` is the full test of the rules; this one catches the two copies
 * of the operations drifting apart.
 */
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { TEST_GIT_ENV } from "@/lib/git/test-git-env";
import { ensureWorkFolder, ownArea } from "../work-folder-disk";

let base: string;
let repo: string;

const git = (...args: string[]): string =>
  execFileSync("git", args, { cwd: repo, encoding: "utf8", env: TEST_GIT_ENV });
const status = (): string => git("status", "--porcelain", "--untracked-files=all");
const area = () => ({ checkout: repo, area: "tmp" as const });
const create = () => ensureWorkFolder(area(), { create: true });
const repair = () => ensureWorkFolder(area(), { create: false });

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "core-work-folders-")));
  repo = join(base, "repo");
  mkdirSync(repo);
  git("init", "--quiet");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(base, { recursive: true, force: true });
});

it("makes a folder git does not see, and puts its .gitignore back", async () => {
  const path = join(repo, ".pi/canopy/tmp");
  expect(await repair()).toEqual({ kind: "absent" });
  expect(await create()).toEqual({ kind: "ready", path });
  writeFileSync(join(path, "x"), "x");
  expect(status()).toBe("");
  rmSync(join(path, ".gitignore"));
  expect(status()).toContain(".pi/canopy/tmp/x");
  expect(await repair()).toEqual({ kind: "ready", path });
  expect(status()).toBe("");
  expect(readdirSync(path).toSorted()).toEqual([".gitignore", "x"]);
  expect(await ownArea(area())).toBe(path);
});

it("makes the folders of several names at once", async () => {
  const names = ["a", "b", "c", "d"];
  const made = await Promise.all(
    names.map((name) => ensureWorkFolder({ ...area(), name }, { create: true })),
  );
  expect(made.map(({ kind }) => kind)).toEqual(names.map(() => "ready"));
});

it.each([".pi", ".pi/canopy", ".pi/canopy/tmp"])("does not use a link at %s", async (at) => {
  const outside = join(base, "outside");
  mkdirSync(join(outside, "tmp"), { recursive: true });
  mkdirSync(join(repo, dirname(at)), { recursive: true });
  symlinkSync(outside, join(repo, at));
  expect((await create()).kind).toBe("failed");
  expect(await ownArea(area())).toBeUndefined();
  expect(readdirSync(outside)).toEqual(["tmp"]);
  expect(readdirSync(join(outside, "tmp"))).toEqual([]);
});

it("replaces a .gitignore that is a link, and leaves what it points to", async () => {
  const outside = join(base, "outside");
  writeFileSync(outside, "mine");
  await create();
  rmSync(join(repo, ".pi/canopy/tmp/.gitignore"));
  symlinkSync(outside, join(repo, ".pi/canopy/tmp/.gitignore"));
  expect((await repair()).kind).toBe("ready");
  expect(readFileSync(outside, "utf8")).toBe("mine");
  expect(status()).toBe("");
});

it("does not use an area with tracked files, also when they are deleted", async () => {
  mkdirSync(join(repo, ".pi/canopy/tmp"), { recursive: true });
  writeFileSync(join(repo, ".pi/canopy/tmp/kept"), "mine");
  git("add", "-A");
  git("commit", "--quiet", "-m", "kept");
  vi.stubEnv("GIT_DIR", join(base, "elsewhere"));
  expect((await create()).kind).toBe("failed");
  expect(await ownArea(area())).toBeUndefined();
  vi.unstubAllEnvs();
  rmSync(join(repo, ".pi/canopy"), { recursive: true });
  expect((await create()).kind).toBe("failed");
  expect(readdirSync(repo)).toEqual([".git"]);
});

it("works outside a git repository, and does not take another git error for that", async () => {
  const plain = join(base, "plain");
  mkdirSync(plain);
  const made = await ensureWorkFolder({ checkout: plain, area: "tmp" }, { create: true });
  expect(made).toEqual({ kind: "ready", path: join(plain, ".pi/canopy/tmp") });

  writeFileSync(join(repo, ".git/index"), "broken");
  expect((await create()).kind).toBe("failed");
  expect(readdirSync(repo)).toEqual([".git"]);
});
