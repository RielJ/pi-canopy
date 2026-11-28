/**
 * Scratch worktrees are fresh git checkouts, so they hold no node_modules: the repo's test and
 * typecheck commands failed there and dependency sources were unreadable. `prepareDependencies`
 * installs offline, or links the checkout's node_modules when that fails.
 */
import { lstat, mkdir, readlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dependencyNotice, prepareDependencies, type RunInstall } from "./scratch-deps";
import { createTempRepo, removeDir, tempDir, type TempRepo } from "./testing/temp-repo";

let dir: string;
let checkout: TempRepo;
let worktree: string;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-scratch-deps-");
  checkout = await createTempRepo(join(dir, "checkout"));
  worktree = join(dir, "worktree");
});

afterEach(async () => {
  await removeDir(dir);
});

/** Commit `files`, install node_modules in the checkout, and add a worktree at that commit. */
async function setUp(files: Record<string, string>, installed: readonly string[]): Promise<void> {
  for (const [path, text] of Object.entries(files)) await checkout.write(path, text);
  await checkout.write(".gitignore", "node_modules/\n");
  checkout.commit("files");
  for (const at of installed) await checkout.write(join(at, "node_modules/dep/index.js"), "1\n");
  checkout.git("worktree", "add", "--detach", "--quiet", worktree);
}

function recorder(exitCode: number): { calls: string[][]; run: RunInstall } {
  const calls: string[][] = [];
  return {
    calls,
    run: async ({ argv, cwd }) => {
      calls.push([cwd, ...argv]);
      // A failed install can leave a partial node_modules behind.
      if (exitCode !== 0) {
        await mkdir(join(cwd, "node_modules/half"), { recursive: true });
        await writeFile(join(cwd, "node_modules/half/x"), "");
      }
      return exitCode === 0 ? { ok: true } : { ok: false, reason: "ERR_PNPM_NO_OFFLINE_TARBALL" };
    },
  };
}

const prepare = (run: RunInstall) =>
  prepareDependencies({ checkout: checkout.path, worktree, context: BACKGROUND_CONTEXT, run });

describe("prepareDependencies", () => {
  it("installs offline with the lockfile's package manager", async () => {
    await setUp({ "package.json": "{}", "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" }, ["."]);
    const install = recorder(0);
    expect(await prepare(install.run)).toEqual({ kind: "installed", manager: "pnpm" });
    expect(install.calls).toEqual([
      [worktree, "pnpm", "install", "--offline", "--frozen-lockfile"],
    ]);
  });

  it("uses npm ci for a package-lock.json", async () => {
    await setUp({ "package.json": "{}", "package-lock.json": "{}" }, ["."]);
    const install = recorder(0);
    expect(await prepare(install.run)).toEqual({ kind: "installed", manager: "npm" });
    expect(install.calls[0]?.slice(1)).toEqual(["npm", "ci", "--offline"]);
  });

  it("links every package's node_modules from the checkout when the install fails", async () => {
    await setUp(
      {
        "package.json": "{}",
        "pnpm-lock.yaml": "lockfileVersion: '9.0'\n",
        "packages/a/package.json": "{}",
        "packages/b/package.json": "{}",
      },
      [".", "packages/a"],
    );
    const outcome = await prepare(recorder(1).run);
    expect(outcome).toEqual({
      kind: "linked",
      count: 2,
      reason: "pnpm install --offline failed: ERR_PNPM_NO_OFFLINE_TARBALL",
    });
    // The partial install is gone and the link points at the checkout's folder.
    expect(await readlink(join(worktree, "node_modules"))).toBe(
      join(checkout.path, "node_modules"),
    );
    expect(await readlink(join(worktree, "packages/a/node_modules"))).toBe(
      join(checkout.path, "packages/a/node_modules"),
    );
    // packages/b has nothing installed in the checkout, so nothing to link.
    await expect(lstat(join(worktree, "packages/b/node_modules"))).rejects.toThrow("ENOENT");
  });

  it("links without trying an install when there is no lockfile", async () => {
    await setUp({ "package.json": "{}" }, ["."]);
    const install = recorder(0);
    expect(await prepare(install.run)).toEqual({
      kind: "linked",
      count: 1,
      reason: "no lockfile",
    });
    expect(install.calls).toEqual([]);
  });

  it("does nothing for a repo without a package.json", async () => {
    await setUp({ "main.go": "package main\n" }, []);
    const install = recorder(0);
    expect(await prepare(install.run)).toEqual({ kind: "none" });
    expect(install.calls).toEqual([]);
  });
});

describe("prepareDependencies for a build worktree (no link)", () => {
  // A build agent writes: `pnpm add` through a linked node_modules would change the user's checkout.
  const installOnly = (run: RunInstall) =>
    prepareDependencies({
      checkout: checkout.path,
      worktree,
      context: BACKGROUND_CONTEXT,
      run,
      link: false,
    });

  it("reports a failed install and leaves no node_modules behind", async () => {
    await setUp({ "package.json": "{}", "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" }, ["."]);
    expect(await installOnly(recorder(1).run)).toEqual({
      kind: "failed",
      reason: "pnpm install --offline failed: ERR_PNPM_NO_OFFLINE_TARBALL",
    });
    await expect(lstat(join(worktree, "node_modules"))).rejects.toThrow("ENOENT");
  });

  it("reports a missing lockfile without linking", async () => {
    await setUp({ "package.json": "{}" }, ["."]);
    expect(await installOnly(recorder(0).run)).toEqual({ kind: "failed", reason: "no lockfile" });
    await expect(lstat(join(worktree, "node_modules"))).rejects.toThrow("ENOENT");
  });

  it("still installs offline", async () => {
    await setUp({ "package.json": "{}", "pnpm-lock.yaml": "lockfileVersion: '9.0'\n" }, ["."]);
    expect(await installOnly(recorder(0).run)).toEqual({ kind: "installed", manager: "pnpm" });
  });
});

describe("dependencyNotice", () => {
  it("tells a build agent to install when the offline install failed", () => {
    expect(
      dependencyNotice({ kind: "failed", reason: "no lockfile" }, "build worktree created"),
    ).toBe(
      "[build worktree created; dependencies not installed (no lockfile). Install them before running the repo's scripts.]",
    );
  });
});
