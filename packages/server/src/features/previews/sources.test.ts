import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { PreviewTarget } from "@/features/runs/preview-target";
import { createScratchWorktrees } from "@/features/runs/tools/scratch";
import {
  createTempRepo,
  removeDir,
  tempDir,
  type TempRepo,
} from "@/features/runs/tools/testing/temp-repo";
import type { CommitSha } from "@/features/runs/tools/git-tree";
import { createPreviewSources } from "./sources";

let dir: string;
let repo: TempRepo;
let first: CommitSha;

beforeEach(async () => {
  dir = await tempDir("pi-canopy-preview-sources-");
  repo = await createTempRepo(join(dir, "repo"));
  await repo.write("app.txt", "v1\n");
  first = repo.commit("v1");
});

afterEach(async () => {
  await removeDir(dir);
});

function sourcesFor(target: () => PreviewTarget | undefined) {
  return createPreviewSources({
    targetOf: async () => target(),
    scratch: createScratchWorktrees({
      dataDir: join(dir, "data"),
      runInstall: async () => ({ ok: true }),
    }),
  });
}

const prepare = (sources: ReturnType<typeof sourcesFor>, log: string[] = []) =>
  sources.prepare({
    threadId: "t1",
    signal: new AbortController().signal,
    log: (l) => log.push(l),
  });

describe("createPreviewSources", () => {
  it("runs in a live worktree as is", async () => {
    const sources = sourcesFor(() => ({ kind: "worktree", path: "/work/tree" }));
    expect(await prepare(sources)).toEqual({
      cwd: "/work/tree",
      source: { kind: "worktree", path: "/work/tree" },
    });
  });

  it("checks a commit out in the thread's preview scratch worktree and counts newer commits", async () => {
    let commit = first;
    const sources = sourcesFor(() => ({
      kind: "commit",
      repoPath: repo.path,
      rootId: "r1",
      threadId: "t1",
      commit,
    }));
    const log: string[] = [];
    const prepared = await prepare(sources, log);
    expect(prepared).toEqual({
      cwd: join(dir, "data", "scratch", "r1", "preview-t1"),
      source: { kind: "commit", commit: first, behind: 0 },
    });
    expect(await readFile(join(prepared.cwd, "app.txt"), "utf8")).toBe("v1\n");
    expect(log[0]).toBe(`[pi-canopy] Checking out ${first.slice(0, 12)} for the preview`);

    for (const version of ["v2", "v3"]) {
      await repo.write("app.txt", `${version}\n`);
      commit = repo.commit(version);
    }
    expect(await sources.behind({ threadId: "t1", commit: first })).toBe(2);
    expect(await sources.behind({ threadId: "t1", commit })).toBe(0);

    // Refresh prepares again: the same worktree moves to the newest commit.
    const moved = await prepare(sources);
    expect(moved.cwd).toBe(prepared.cwd);
    expect(await readFile(join(moved.cwd, "app.txt"), "utf8")).toBe("v3\n");
  });

  it("refuses a thread without a repo", async () => {
    await expect(prepare(sourcesFor(() => undefined))).rejects.toThrow(
      "This thread has no repo to run a preview in",
    );
  });
});
