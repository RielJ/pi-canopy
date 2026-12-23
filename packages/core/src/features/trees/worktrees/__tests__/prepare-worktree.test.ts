/** A project's worktree setup on real git worktrees: copied files, the install command, failures. */
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { WorktreeSetup } from "@pi-canopy/shared/project-setup/project-setup";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { prepareWorktree } from "../prepare-worktree";
import { createWorktreeFixture, type WorktreeFixture } from "./worktree-testing";

let fx: WorktreeFixture;
let setup: WorktreeSetup;

beforeEach(async () => {
  setup = { install: null, copyFiles: [] };
  fx = await createWorktreeFixture({ setupOf: () => setup });
  await fx.repo.write(".gitignore", ".env*\nruns.log\nnode_modules\n");
  fx.repo.commit("ignore");
});
afterEach(() => fx.close());

async function ensure(): Promise<string> {
  const made = await fx.worktrees.ensure({ threadId: fx.headId, kind: "build" });
  if (made.kind !== "ready") throw new Error(made.message);
  return made.path;
}
const problemAt = (path: string) => fx.worktrees.setupProblemAt(path);

describe("the setup of a new worktree", () => {
  it("copies the listed files, then runs the install in the folder", async () => {
    await fx.repo.write("packages/web/.env.local", "KEY=1\n");
    await fx.repo.write(".env", "NOT=listed\n");
    setup = {
      install: "cp packages/web/.env.local runs.log",
      copyFiles: ["packages/web/.env.local"],
    };
    const path = await ensure();
    expect(await readFile(join(path, "packages/web/.env.local"), "utf8")).toBe("KEY=1\n");
    expect(await readFile(join(path, "runs.log"), "utf8")).toBe("KEY=1\n");
    expect(existsSync(join(path, ".env"))).toBe(false);
    expect(problemAt(path)).toBeNull();
    expect(fx.repo.git("-C", path, "status", "--porcelain")).toBe("");
  });

  it("runs once per folder, and again for one that was removed", async () => {
    setup = { install: "echo ran >> runs.log", copyFiles: [] };
    const path = await ensure();
    await ensure();
    expect(await readFile(join(path, "runs.log"), "utf8")).toBe("ran\n");
    await rm(path, { recursive: true });
    fx.repo.git("worktree", "prune");
    await ensure();
    expect(await readFile(join(path, "runs.log"), "utf8")).toBe("ran\n");
  });

  it("keeps the folder when the install fails, with the end of what it said", async () => {
    setup = { install: "echo no such package >&2; exit 3", copyFiles: [] };
    const path = await ensure();
    expect(existsSync(join(path, "README.md"))).toBe(true);
    expect(problemAt(path)).toContain("ended with exit code 3");
    expect(problemAt(path)).toContain("no such package");
  });

  it("does not copy a file git would commit, one that is gone, or a folder", async () => {
    await fx.repo.write("secrets.json", "{}\n");
    await fx.repo.write("node_modules/dep/index.js", "\n");
    setup = { install: null, copyFiles: ["secrets.json", ".env.gone", "node_modules"] };
    const path = await ensure();
    expect(existsSync(join(path, "secrets.json"))).toBe(false);
    expect(problemAt(path)?.split("\n")).toEqual([
      "`secrets.json` was not copied: git does not ignore it, so it would be committed.",
      "`.env.gone` is not in the main checkout.",
      "`node_modules` is not a file.",
    ]);
  });

  it("does not copy through a link that leaves the worktree", async () => {
    // Relative, so it leads somewhere else from the worktree than from the checkout.
    await fx.repo.link("shared", "../outside");
    fx.repo.commit("link");
    await fx.repo.write("../outside/.env", "KEY=1\n");
    const path = await ensure();
    const outside = join(dirname(path), "outside");
    await mkdir(outside);
    const problem = await prepareWorktree({
      repoPath: fx.repo.path,
      path,
      setup: { install: null, copyFiles: ["shared/.env"] },
    });
    expect(problem).toContain("`shared/.env` was not copied");
    expect(existsSync(join(outside, ".env"))).toBe(false);
  });

  it("stops an install that does not end, with what it started", async () => {
    const path = await ensure();
    const problem = await prepareWorktree({
      repoPath: fx.repo.path,
      path,
      setup: { install: "sleep 30 & sleep 30", copyFiles: [] },
      timeoutMs: 1000,
    });
    expect(problem).toContain("was stopped after 1 s");
  });

  it("runs the setup again when the server stopped in the middle of it", async () => {
    const path = await ensure();
    // What a server that stops leaves on record: read off a setup that is still running.
    let unfinished: string | null = null;
    setup = { install: "sleep 0.5; echo ran >> runs.log", copyFiles: [] };
    await rm(path, { recursive: true });
    fx.repo.git("worktree", "prune");
    const running = ensure();
    await expect.poll(() => (unfinished = problemAt(path))).not.toBeNull();
    await running;
    expect(problemAt(path)).toBeNull();

    fx.worktreeRecords.setSetupProblem({
      threadId: fx.headId,
      kind: "build",
      problem: unfinished,
    });
    await ensure();
    expect(await readFile(join(path, "runs.log"), "utf8")).toBe("ran\nran\n");
    expect(problemAt(path)).toBeNull();
  });
});
