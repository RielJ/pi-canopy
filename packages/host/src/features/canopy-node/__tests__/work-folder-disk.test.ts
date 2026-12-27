/**
 * The rules of shared's `work-folders.ts` on the host's disk and real git repositories: what matters
 * is what git lists and commits. Core's `work-folder-disk.test.ts` checks its own operations.
 */
import { execFileSync } from "node:child_process";
import {
  lstatSync,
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
import { workFolderPath } from "@pi-canopy/shared/work-folders/work-folders";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ensureWorkFolder } from "../work-folder-disk";

let base: string;
let repo: string;

const git = (...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd: repo,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_SYSTEM: "/dev/null",
      // Git reads `~/.config/git/ignore` even with no global config, and it can ignore `.pi/`.
      XDG_CONFIG_HOME: "/dev/null",
    },
  });
const status = (): string => git("status", "--porcelain", "--untracked-files=all");
const scratch = () => ({ checkout: repo, area: "tmp" as const });
const create = () => ensureWorkFolder(scratch(), { create: true });
const repair = () => ensureWorkFolder(scratch(), { create: false });

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "work-folders-")));
  repo = join(base, "repo");
  mkdirSync(repo);
  git("init", "--quiet");
  writeFileSync(join(repo, "a.txt"), "a");
  git("add", "-A");
  git("commit", "--quiet", "-m", "a");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

it("is one folder in a worktree and one per name in a shared checkout", () => {
  expect(workFolderPath({ checkout: "/w", area: "tmp" })).toBe("/w/.pi/canopy/tmp");
  expect(workFolderPath({ checkout: "/w/", area: "tmp" })).toBe("/w/.pi/canopy/tmp");
  expect(workFolderPath({ checkout: "/p", area: "tmp", name: "ab12" })).toBe(
    "/p/.pi/canopy/tmp/ab12",
  );
});

it("makes a folder git does not see, and changes nothing the second time", async () => {
  const path = join(repo, ".pi/canopy/tmp");
  expect(await create()).toEqual({ kind: "ready", path });
  writeFileSync(join(path, "x.sh"), "x");
  const before = lstatSync(join(path, ".gitignore")).ino;
  expect(await create()).toEqual({ kind: "ready", path });
  expect(lstatSync(join(path, ".gitignore")).ino).toBe(before);
  expect(status()).toBe("");
  git("add", "-A");
  expect(git("diff", "--cached", "--name-only")).toBe("");
});

it("makes a shared folder git does not see, and puts its ignore file back", async () => {
  const shared = { checkout: repo, area: "shared", name: "ab12" } as const;
  const path = join(repo, ".pi/canopy/shared/ab12");
  expect(await ensureWorkFolder(shared, { create: true })).toEqual({ kind: "ready", path });
  writeFileSync(join(path, "x.sh"), "x");
  expect(status()).toBe("");
  rmSync(join(repo, ".pi/canopy/shared/.gitignore"));
  expect(status()).not.toBe("");
  await ensureWorkFolder(shared, { create: false });
  expect(status()).toBe("");
});

it("makes the folders of several names at once", async () => {
  const names = ["a", "b", "c", "d"];
  const made = await Promise.all(
    names.map((name) => ensureWorkFolder({ ...scratch(), name }, { create: true })),
  );
  expect(made.map(({ kind }) => kind)).toEqual(names.map(() => "ready"));
  expect(readdirSync(join(repo, ".pi/canopy/tmp")).toSorted()).toEqual([".gitignore", ...names]);
});

it.each([
  ["rm -rf .pi/canopy", () => rmSync(join(repo, ".pi/canopy"), { recursive: true })],
  ["git clean -fdx", () => git("clean", "-fdxq")],
])("comes back after %s", async (_name, remove) => {
  await create();
  remove();
  expect(await repair()).toEqual({ kind: "absent" });
  mkdirSync(join(repo, ".pi/canopy/tmp"), { recursive: true });
  writeFileSync(join(repo, ".pi/canopy/tmp/x"), "x");
  expect(status()).toContain(".pi/canopy/tmp/x");
  expect((await repair()).kind).toBe("ready");
  expect(status()).toBe("");
  git("add", "-A");
  expect(git("diff", "--cached", "--name-only")).toBe("");
});

it("replaces a .gitignore that no longer ignores everything", async () => {
  await create();
  writeFileSync(join(repo, ".pi/canopy/tmp/.gitignore"), "!keep\n");
  expect((await repair()).kind).toBe("ready");
  expect(readFileSync(join(repo, ".pi/canopy/tmp/.gitignore"), "utf8")).toBe("*\n");
});

it("replaces a .gitignore that is a link, and leaves what it points to", async () => {
  const outside = join(base, "outside");
  writeFileSync(outside, "mine");
  await create();
  rmSync(join(repo, ".pi/canopy/tmp/.gitignore"));
  symlinkSync(outside, join(repo, ".pi/canopy/tmp/.gitignore"));
  expect((await create()).kind).toBe("ready");
  expect(readFileSync(outside, "utf8")).toBe("mine");
  expect(status()).toBe("");
});

it.each([".pi", ".pi/canopy", ".pi/canopy/tmp"])(
  "does not use %s when it is a file or a link",
  async (at) => {
    const outside = join(base, "outside");
    mkdirSync(outside);
    mkdirSync(join(repo, dirname(at)), { recursive: true });
    symlinkSync(outside, join(repo, at));
    expect((await create()).kind).toBe("failed");
    expect(readdirSync(outside)).toEqual([]);

    rmSync(join(repo, at));
    writeFileSync(join(repo, at), "mine");
    expect((await create()).kind).toBe("failed");
    expect(readFileSync(join(repo, at), "utf8")).toBe("mine");
  },
);

it("does not use an area with tracked files, also when they are deleted", async () => {
  mkdirSync(join(repo, ".pi/canopy/tmp"), { recursive: true });
  writeFileSync(join(repo, ".pi/canopy/tmp/kept"), "mine");
  git("add", "-A");
  git("commit", "--quiet", "-m", "kept");
  expect((await create()).kind).toBe("failed");
  expect(status()).toBe("");
  rmSync(join(repo, ".pi/canopy"), { recursive: true });
  expect((await create()).kind).toBe("failed");
  expect(readdirSync(repo)).not.toContain(".pi/canopy");
});

it("works beside other tracked files in .pi/canopy, and outside a git repository", async () => {
  mkdirSync(join(repo, ".pi/canopy"), { recursive: true });
  writeFileSync(join(repo, ".pi/canopy/config"), "mine");
  git("add", "-A");
  git("commit", "--quiet", "-m", "config");
  expect((await create()).kind).toBe("ready");
  expect(status()).toBe("");

  const plain = join(base, "plain");
  mkdirSync(plain);
  const made = await ensureWorkFolder({ checkout: plain, area: "tmp" }, { create: true });
  expect(made.kind).toBe("ready");
});

it("asks the checkout's own repository, and does not take a git error for no repository", async () => {
  mkdirSync(join(repo, ".pi/canopy/tmp"), { recursive: true });
  writeFileSync(join(repo, ".pi/canopy/tmp/kept"), "mine");
  git("add", "-A");
  vi.stubEnv("GIT_DIR", join(base, "elsewhere"));
  try {
    expect((await create()).kind).toBe("failed");
  } finally {
    vi.unstubAllEnvs();
  }
  writeFileSync(join(repo, ".git/index"), "broken");
  expect((await create()).kind).toBe("failed");
  expect(readdirSync(join(repo, ".pi/canopy/tmp"))).toEqual(["kept"]);
});

it("reports a checkout that is gone instead of throwing", async () => {
  rmSync(repo, { recursive: true });
  expect((await create()).kind).toBe("failed");
});
