/** What a node hears about files that changed since it read them, over a real git repo. */
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createKeyedLock } from "@/lib/keyed-lock";
import { landBranch } from "../../landing/landing-git";
import {
  createWorktreeFixture,
  type WorktreeFixture,
} from "../../worktrees/__tests__/worktree-testing";
import { createReadFiles, type ReadFiles } from "../read-files";

let fx: WorktreeFixture;
let reads: ReadFiles;
beforeEach(async () => {
  fx = await createWorktreeFixture();
  const { store, records, worktrees } = fx;
  reads = createReadFiles({
    store,
    records,
    worktrees,
    log: pino({ level: "silent" }),
  });
});
afterEach(() => fx.close());

function add(id: string, mode: "discuss" | "build", parentId = fx.headId): void {
  const parent = fx.records.getThread(parentId);
  if (parent === undefined) throw new Error(`no ${parentId}`);
  const { treeId } = parent;
  fx.records.createThread({ id, treeId, parentId, title: id, kind: "side_quest", mode });
}

const read = (id: string, ...paths: string[]) =>
  reads.called(id, { kind: "read", paths, status: "done" });

/** The block the node's next message starts with, which then counts as delivered. */
async function told(id: string): Promise<string | undefined> {
  const rider = await reads.riderFor(id);
  rider?.delivered();
  return rider?.text;
}

const line = (path: string, by = "") =>
  `${path} changed since you read it${by}. Re-read it before relying on it.`;
const block = (...lines: string[]) => ["<canopy-notice>", ...lines, "</canopy-notice>"].join("\n");

/** A node with a worktree of its own, cut from the parent's branch. */
async function addBuild(id: string, parentId?: string): Promise<string> {
  add(id, "build", parentId);
  const base = parentId === undefined ? undefined : branchOf(parentId);
  const made = await fx.worktrees.ensure({ threadId: id, kind: "edit", base });
  if (made.kind !== "ready") throw new Error(made.kind);
  return made.record.path;
}

function branchOf(id: string): string {
  const branch = fx.worktrees.recordOf({ threadId: id, kind: "edit" })?.branch;
  if (branch === undefined || branch === null) throw new Error(`${id} has no branch`);
  return branch;
}

/** Lands `child` on `target`, as `land-child.ts` does. */
async function land(child: string, target: string): Promise<void> {
  const [from, to] = [child, target].map((threadId) =>
    fx.worktrees.recordOf({ threadId, kind: "edit" }),
  );
  if (from === undefined || to === undefined) throw new Error("no worktree");
  const landed = await landBranch({
    worktree: from.path,
    target: { repoPath: fx.repo.path, branch: branchOf(target), ownerPath: to.path },
    message: `canopy: ${child}`,
    lock: createKeyedLock(),
    onMove: ({ branch, files }) =>
      reads.moved(
        branch === "child"
          ? { ownerId: child, files }
          : { ownerId: target, files, landedBy: child },
      ),
  });
  expect(landed.kind).toBe("landed");
}

describe("a node that reads the project's checkout", () => {
  // Below a build head it would read the head's worktree.
  beforeEach(() => {
    const { path } = fx.repo;
    fx.records.createTree({
      tree: {
        harness: "pi",
        projectId: null,
        repo: { path, baseBranch: "main", baseSha: fx.baseSha },
        title: "Talk",
      },
      head: { id: "d", title: "d", mode: "discuss" },
    });
  });

  it("hears once about a file that changed, and not about the others", async () => {
    await fx.repo.write("other.md", "one\n");
    fx.repo.commit("other");
    read("d", "README.md", "other.md");
    expect(await told("d")).toBeUndefined();

    await fx.repo.write("README.md", "two\n");
    fx.repo.commit("second");
    expect(await told("d")).toBe(block(line("README.md")));
    expect(await told("d")).toBeUndefined();
  });

  it("hears nothing when it read the file again", async () => {
    read("d", "README.md");
    await reads.riderFor("d");
    await fx.repo.write("README.md", "two\n");
    fx.repo.commit("second");
    read("d", "README.md");
    expect(await told("d")).toBeUndefined();
  });

  it("is told again when the message did not arrive", async () => {
    read("d", "README.md");
    await reads.riderFor("d");
    await fx.repo.write("README.md", "two\n");
    fx.repo.commit("second");
    expect((await reads.riderFor("d"))?.text).toBe(block(line("README.md")));
    expect(await told("d")).toBe(block(line("README.md")));
  });

  it("passes what it read on to a fork", async () => {
    read("d", "README.md");
    await reads.riderFor("d");
    add("f", "discuss", "d");
    reads.copy({ from: "d", to: "f" });
    await fx.repo.write("README.md", "two\n");
    fx.repo.commit("second");
    expect(await told("f")).toBe(block(line("README.md")));
    expect(await told("d")).toBe(block(line("README.md")));
  });
});

describe("a node with its own worktree", () => {
  it("hears about a child's landing, by name, and not about its own commits", async () => {
    const lead = await addBuild("lead");
    const child = await addBuild("child", "lead");
    read("lead", "README.md", "mine.md");
    await reads.riderFor("lead");
    await writeFile(join(lead, "mine.md"), "mine\n");
    fx.repo.git("-C", lead, "add", "mine.md");
    fx.repo.git("-C", lead, "commit", "--quiet", "-m", "mine");
    expect(await told("lead")).toBeUndefined();

    await writeFile(join(child, "README.md"), "from child\n");
    await land("child", "lead");
    expect(await told("lead")).toBe(block(line("README.md", ' (landed by 1A.2A "child" (child))')));
    expect(await told("lead")).toBeUndefined();
  });

  it("hears about a sibling's work when its own landing merges it in", async () => {
    await addBuild("lead");
    const a = await addBuild("a", "lead");
    const b = await addBuild("b", "lead");
    read("b", "README.md", "b.md");
    await writeFile(join(a, "README.md"), "from a\n");
    await land("a", "lead");
    expect(await told("b")).toBeUndefined();

    await writeFile(join(b, "b.md"), "from b\n");
    await land("b", "lead");
    expect(await told("b")).toBe(block(line("README.md")));
  });

  it("tells the nodes that work in its folder too", async () => {
    await addBuild("lead");
    add("helper", "discuss", "lead");
    const child = await addBuild("child", "lead");
    read("helper", "README.md");
    await reads.riderFor("helper");
    await writeFile(join(child, "README.md"), "from child\n");
    await land("child", "lead");
    expect(await told("helper")).toContain("README.md changed since you read it");
  });
});
