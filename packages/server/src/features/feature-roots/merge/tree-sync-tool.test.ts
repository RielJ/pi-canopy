import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type ThreadDoc, ThreadDocSchema } from "@pi-canopy/shared/threads/thread-doc";
import { afterEach, describe, expect, it } from "vitest";
import { createFixture, type Fixture, tempDir } from "@/features/build/testing/git-fixture";
import {
  openToolHarness,
  resultText,
  type ToolHarness,
} from "@/features/runs/tools/testing/tool-harness";
import { ThreadDocs } from "@/features/threads/thread-docs";
import { createTreeSyncTool, syncedText } from "./tree-sync-tool";

const ctx = BACKGROUND_CONTEXT;
const FEATURE = "canopy/feat";
/** Not "1": the harness's own conversation, the Build node, has that id. */
const ROOT = "root-1";

let dir: string | undefined;
let h: ToolHarness | undefined;

afterEach(async () => {
  await h?.close();
  h = undefined;
  if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  dir = undefined;
});

function doc(fields: Partial<ThreadDoc>): ThreadDoc {
  return ThreadDocSchema.parse({
    kind: "fork",
    title: "Parser",
    rootId: ROOT,
    parentId: ROOT,
    forkGroupId: null,
    anchorEntryId: null,
    brief: null,
    mode: "build",
    lifecycle: "active",
    archived: false,
    dependsOn: [],
    summary: null,
    dropReason: null,
    createdAt: 0,
    ...fields,
  });
}

/** A worktree on a new branch cut from the tree branch. */
async function worktree(repo: Fixture, name: string): Promise<Fixture> {
  const path = join(dir ?? "", "worktrees", name);
  repo.git("worktree", "add", "--quiet", "-b", name, path, FEATURE);
  return createFixture(path, { existing: true });
}

/** Moves the tree branch: another node commits `file` and fast-forwards the branch to it. */
async function land(repo: Fixture, other: Fixture, file: string, content: string) {
  await other.write(file, content);
  const sha = other.commit(`land ${file}`);
  repo.git("branch", "--force", FEATURE, sha);
}

async function setUp(options: { featureBranch?: boolean } = {}) {
  dir = await tempDir("tree-sync-");
  const repo = await createFixture(join(dir, "repo"));
  await repo.write("shared.txt", "one\n");
  const baseSha = repo.commit("init");
  repo.git("branch", FEATURE);
  const node = await worktree(repo, "canopy/parser");
  const other = await worktree(repo, "canopy/other");
  h = await openToolHarness({ dir, tools: [createTreeSyncTool()] });
  const threadId = String(h.conversation.id);
  await h.harness.commit(async (tx) => {
    await tx.doc(
      ThreadDocs,
      ROOT,
      doc({
        kind: "head",
        parentId: null,
        mode: "discuss",
        ...(options.featureBranch === false ? {} : { featureBranch: FEATURE }),
        repo: { path: repo.path, baseBranch: FEATURE, baseSha },
      }),
    );
    await tx.doc(
      ThreadDocs,
      threadId,
      doc({ build: { branch: "canopy/parser", worktree: node.path, startSha: baseSha } }),
    );
  }, ctx);
  return { h, repo, node, other };
}

describe("tree_sync (U4b)", () => {
  it("merges what another node landed and names the changed files", async () => {
    const { h, repo, node, other } = await setUp();
    await node.write("src/a.ts", "a\n");
    node.commit("parser work");
    await land(repo, other, "src/b.ts", "b\n");

    const result = await h.call("tree_sync", {});
    expect(result.isError).toBe(false);
    expect(resultText(result)).toContain("1 files changed:\n- src/b.ts");
    expect(await readFile(join(node.path, "src/b.ts"), "utf8")).toBe("b\n");

    const again = await h.call("tree_sync", {});
    expect(resultText(again)).toContain(`already has the latest ${FEATURE}`);
  });

  it("leaves a conflict marked, and a second call concludes the resolved merge", async () => {
    const { h, repo, node, other } = await setUp();
    await node.write("shared.txt", "mine\n");
    node.commit("parser work");
    await land(repo, other, "shared.txt", "theirs\n");

    const conflict = await h.call("tree_sync", {});
    expect(conflict.isError).toBe(true);
    expect(resultText(conflict)).toContain("conflict in:\n- shared.txt");

    const unresolved = await h.call("tree_sync", {});
    expect(unresolved.isError).toBe(true);

    await node.write("shared.txt", "both\n");
    const resolved = await h.call("tree_sync", {});
    expect(resolved.isError).toBe(false);
    const merged = repo.git("-C", node.path, "merge-base", "--is-ancestor", FEATURE, "HEAD");
    expect(merged).toBe("");
    expect(node.git("status", "--porcelain")).toBe("");
  });

  it("refuses outside a feature tree", async () => {
    const { h } = await setUp({ featureBranch: false });
    const result = await h.call("tree_sync", {});
    expect(result.isError).toBe(true);
    expect(resultText(result)).toContain("no tree branch to sync from");
  });
});

describe("syncedText", () => {
  it("lists at most 20 files", () => {
    const files = Array.from({ length: 23 }, (_, i) => `f${i}.ts`);
    const text = syncedText({ branch: FEATURE, tip: "abcdef1234", files });
    expect(text).toContain("23 files changed");
    expect(text).toContain("- and 3 more");
    expect(text).not.toContain("f20.ts");
  });
});
