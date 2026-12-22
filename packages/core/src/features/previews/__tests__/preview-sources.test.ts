/** Where a preview runs, over a real repo and the real tree records. */
import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  createWorktreeFixture,
  type WorktreeFixture,
} from "@/features/trees/worktrees/__tests__/worktree-testing";
import { createPreviewSources, type PreviewSources } from "../preview-sources";

let fx: WorktreeFixture;
let sources: PreviewSources;

beforeEach(async () => {
  fx = await createWorktreeFixture();
  sources = createPreviewSources({
    records: fx.records,
    worktrees: fx.worktreeRecords,
    dataDir: fx.dataDir,
  });
});
afterEach(() => fx.close());

const prepare = () =>
  sources.prepare({
    threadId: fx.headId,
    signal: new AbortController().signal,
    log: () => undefined,
  });

it("runs an open node in its worktree, and a closed one at its branch in a scratch", async () => {
  const made = await fx.worktrees.ensure({ threadId: fx.headId, kind: "build" });
  if (made.kind !== "ready") throw new Error(made.message);
  expect(await prepare()).toEqual({
    cwd: made.path,
    source: { kind: "worktree", path: made.path },
  });

  await writeFile(join(made.path, "README.md"), "the node's work\n");
  fx.repo.git("-C", made.path, "commit", "--quiet", "--no-gpg-sign", "-am", "work");
  const tip = fx.repo.git("-C", made.path, "rev-parse", "HEAD").trim();
  fx.records.updateThread({ id: fx.headId, patch: { lifecycle: "completed" } });

  const scratch = await prepare();
  expect(scratch.source).toEqual({ kind: "commit", commit: tip, behind: 0 });
  expect(scratch.cwd).toBe(
    join(await realpath(fx.dataDir), "scratch", fx.headId, `preview-${fx.headId}`),
  );
  expect(await readFile(join(scratch.cwd, "README.md"), "utf8")).toBe("the node's work\n");
});

it("counts newer commits, moves to the newest on a refresh, and links node_modules", async () => {
  await fx.repo.write("package.json", "{}\n");
  await mkdir(join(fx.repo.path, "node_modules", "dep"), { recursive: true });
  await writeFile(join(fx.repo.path, ".git", "info", "exclude"), "node_modules/\n");
  const first = fx.repo.commit("package");

  const before = await prepare();
  expect(before.source).toMatchObject({ commit: first });
  expect(existsSync(join(before.cwd, "node_modules", "dep"))).toBe(true);

  await fx.repo.write("README.md", "two\n");
  const second = fx.repo.commit("second");
  expect(await sources.behind({ threadId: fx.headId, commit: first })).toBe(1);

  const after = await prepare();
  expect(after).toEqual({
    cwd: before.cwd,
    source: { kind: "commit", commit: second, behind: 0 },
  });
  expect(await readFile(join(after.cwd, "README.md"), "utf8")).toBe("two\n");
  expect(existsSync(join(after.cwd, "node_modules", "dep"))).toBe(true);

  await sources.discard(fx.headId);
  expect(existsSync(after.cwd)).toBe(false);
  expect(existsSync(join(fx.repo.path, "node_modules", "dep"))).toBe(true);
});
