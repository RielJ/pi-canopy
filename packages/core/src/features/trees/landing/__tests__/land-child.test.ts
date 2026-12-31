/** Build children on the fake harness and a real repository: their work lands before they are done. */
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeHarness } from "@/features/harness/fake/fake-harness";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { createHarnessRegistry } from "@/features/harness/registry/registry";
import { MAX_CONFLICT_NOTES } from "../../children/settle";
import type { ThreadRecord } from "../../records/thread-records";
import {
  callTool,
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";
import { createWorktreeCleanup } from "../../worktrees/cleanup";

const HELD: ScriptedTurn = { steps: [{ kind: "hold" }], usage: null };

let fx: NodeFixture;
beforeEach(async () => {
  fx = await createNodeFixture();
});
afterEach(() => fx.close());

type Proposed = { title: string; after?: string; waitsFor?: { node: string; need: string }[] };

/** Proposes build children. */
const propose = (...children: Proposed[]) =>
  callTool(fx, {
    threadId: fx.headId,
    name: "propose_children",
    callId: "propose",
    input: {
      children: children.map((each) => ({ ...each, brief: `Do ${each.title}.`, mode: "build" })),
    },
  });

function child(title: string): ThreadRecord {
  const found = fx.records
    .listThreads({ treeId: fx.headId, archived: true })
    .find((thread) => thread.title === title);
  if (found === undefined) throw new Error(`no child ${title}`);
  return found;
}

function folder(title: string): string {
  const { worktreePath } = child(title);
  if (worktreePath === null) throw new Error(`${title} has no worktree`);
  return worktreePath;
}

function release(title: string): void {
  const { sessionId } = child(title);
  if (sessionId === null) throw new Error(`${title} has no session`);
  fx.fake.release({ sessionId });
}

const branchOf = (threadId: string, kind: "edit" | "build" = "edit"): string => {
  const branch = fx.worktreeRecords.get({ threadId, kind })?.branch;
  if (branch === undefined || branch === null) throw new Error(`${threadId} has no branch`);
  return branch;
};
const headBranch = () => branchOf(fx.headId, "build");
const show = (branch: string, file: string) => fx.repo.git("show", `${branch}:${file}`);

const started = (title: string) =>
  vi.waitFor(() => expect(messagesTo(fx, child(title).id)[0]).toMatch(`Do ${title}.`));
const becomes = (title: string, lifecycle: ThreadRecord["lifecycle"]) =>
  vi.waitFor(() => expect(child(title).lifecycle).toBe(lifecycle), { timeout: 5000 });
const isTold = (threadId: string, text: string) =>
  vi.waitFor(() => expect(messagesTo(fx, threadId).join("\n")).toContain(text), { timeout: 5000 });

/** What the child's turn does: writes the files, reports and ends. */
async function work(title: string, files: Record<string, string>): Promise<void> {
  await started(title);
  for (const [file, text] of Object.entries(files))
    await writeFile(join(folder(title), file), text);
  await callTool(fx, {
    threadId: child(title).id,
    name: "report",
    callId: `report-${title}`,
    input: { result: "done", text: `${title} is written.` },
  });
  release(title);
}

/** Two children that change one line differently; `a` is done and `b` has its first note. */
async function conflicting(): Promise<void> {
  await propose({ title: "a" }, { title: "b" });
  await started("a");
  await started("b");
  await work("a", { "README.md": "from a\n" });
  await becomes("a", "completed");
  await work("b", { "README.md": "from b\n" });
  await isTold(child("b").id, "- `README.md`");
}

const conflictNotes = () =>
  messagesTo(fx, child("b").id).filter((text) => text.includes("conflicts with the branch"));

describe("a build child that is done", () => {
  it("lands before the next wave starts, and its folder goes while its branch stays", async () => {
    const log = pino({ level: "silent" });
    const registry = createHarnessRegistry([{ harness: fx.fake }]);
    const { records, worktreeRecords: worktrees } = fx;
    const now = () => fx.clock.now;
    const cleanup = createWorktreeCleanup({ records, worktrees, registry, log, now });
    cleanup.start();
    fx.fake.script([HELD]);
    await propose({ title: "a" }, { title: "b", after: "a" });
    await started("a");
    const path = folder("a");
    await work("a", { "a.txt": "a\n" });
    await becomes("a", "completed");
    await started("b");

    expect(show(headBranch(), "a.txt")).toBe("a\n");
    expect(existsSync(join(folder("b"), "a.txt"))).toBe(true);
    await vi.waitFor(() => expect(existsSync(path)).toBe(false), { timeout: 5000 });
    expect(show(branchOf(child("a").id), "a.txt")).toBe("a\n");
    cleanup.stop();
  });

  it("tells the lead who built on the earlier work when a reopened node lands new work", async () => {
    // Only for a: a held turn of the head would keep its messages back.
    fx.fake.script([HELD]);
    await propose(
      { title: "a" },
      { title: "b", after: "a" },
      { title: "c", after: "b", waitsFor: [{ node: "a", need: "its part" }] },
    );
    await work("a", { "a.txt": "one\n" });
    await becomes("a", "completed");
    await started("b");
    const notes = () =>
      messagesTo(fx, fx.headId).filter((text) => text.includes('1A "a" has new work'));

    const redo = async (
      callId: string,
      files: Record<string, string>,
      beforeReport = async (): Promise<unknown> => undefined,
    ) => {
      // A message is what reopens a node, and each one counts.
      const { id, messageCount } = child("a");
      fx.records.updateThread({
        id,
        patch: { lifecycle: "active", reportedAt: null, messageCount: messageCount + 1 },
      });
      const session = await fx.nodes.sessions.ensureSession(id);
      if (!session.ok) throw new Error(session.error.message);
      for (const [file, text] of Object.entries(files)) {
        await writeFile(join(folder("a"), file), text);
      }
      await beforeReport();
      await callTool(fx, {
        threadId: child("a").id,
        name: "report",
        callId,
        input: { result: "done", text: `${callId}.` },
      });
      await becomes("a", "completed");
      await isTold(fx.headId, `${callId}.`);
    };
    // Nothing changed, so nobody has to look.
    await redo("again", {});
    expect(notes()).toEqual([]);

    await redo("changed", { "a.txt": "two\n" });
    await vi.waitFor(() => expect(notes()).toHaveLength(1), { timeout: 5000 });
    expect(notes()[0]).toContain(`- ${child("b").label} "b"`);
    // It has not started, so it gets the new work.
    expect(notes()[0]).not.toContain('"c"');

    // Core stopped after the merge and before it wrote down what landed.
    await redo("merged", { "a.txt": "three\n" }, () =>
      fx.nodes.landing.land(child("a"), { isCurrent: () => true, runsChecks: false }),
    );
    await vi.waitFor(() => expect(notes()).toHaveLength(2), { timeout: 5000 });
    // Told once: the next report without new work tells nobody.
    await redo("same", {});
    expect(notes()).toHaveLength(2);
  });

  it("lands while a command it left running goes on, and tells the parent", async () => {
    fx.fake.script([HELD]);
    await propose({ title: "a" });
    await started("a");
    const { sessionId } = child("a");
    if (sessionId === null) throw new Error("no session");
    fx.fake.setCommandAges({ sessionId, ages: [1000] });
    await work("a", { "a.txt": "a\n" });
    await becomes("a", "completed");
    expect(show(headBranch(), "a.txt")).toBe("a\n");
    await isTold(fx.headId, "a command it started still ran");
  });

  it("stays open with a conflict until it is resolved", async () => {
    fx.fake.script([HELD, HELD]);
    await conflicting();
    expect(child("b").lifecycle).toBe("active");
    expect(show(headBranch(), "README.md")).toBe("from a\n");

    await writeFile(join(folder("b"), "README.md"), "from a and b\n");
    fx.nodes.scheduler.kick(fx.headId);
    await becomes("b", "completed");
    expect(show(headBranch(), "README.md")).toBe("from a and b\n");

    // The head's Changes view leaves out these two moves of its branch.
    const [first, second, ...more] = fx.nodes.snapshots.landings(fx.headId);
    expect(more).toEqual([]);
    expect(first?.from).toBe(fx.baseSha);
    expect(second).toEqual({ from: first?.to, to: fx.repo.git("rev-parse", headBranch()).trim() });
  });

  it(
    "tells the parent once after the last conflict note, also across a restart",
    { timeout: 20_000 },
    async () => {
      fx.fake.script([HELD, HELD]);
      await conflicting();
      await isTold(fx.headId, `did not resolve that after ${MAX_CONFLICT_NOTES} notes`);
      expect(conflictNotes()).toHaveLength(MAX_CONFLICT_NOTES);

      await fx.nodes.stop();
      const after = await fx.restart();
      const quiet = vi.spyOn(after.nodes.sessions, "isQuiet");
      after.nodes.start();
      await vi.waitFor(() => expect(quiet.mock.calls.length).toBeGreaterThanOrEqual(2));
      await after.nodes.stop();
      expect(conflictNotes()).toHaveLength(MAX_CONFLICT_NOTES);
      const told = messagesTo(fx, fx.headId).filter((text) => text.includes("did not resolve"));
      expect(told).toHaveLength(1);
      expect(child("b").lifecycle).toBe("active");
    },
  );

  it("keeps its work on its branch when the parent's folder has uncommitted changes", async () => {
    fx.fake.script([HELD]);
    await propose({ title: "a" });
    await started("a");
    const head = await fx.worktrees.ensure({ threadId: fx.headId, kind: "build" });
    if (head.kind === "failed") throw new Error(head.message);
    await writeFile(join(head.path, "README.md"), "the head is at work\n");
    await work("a", { "a.txt": "a\n" });
    await becomes("a", "completed");

    expect(fx.repo.git("rev-parse", headBranch()).trim()).toBe(fx.baseSha);
    await isTold(fx.headId, `git merge ${branchOf(child("a").id)}`);
  });

  it("stays open when git fails, tells the parent once, and lands on a later kick", async () => {
    fx.fake.script([HELD]);
    await propose({ title: "a" });
    await started("a");
    const gitDir = fx.repo.git("-C", folder("a"), "rev-parse", "--absolute-git-dir").trim();
    const lock = join(gitDir, "index.lock");
    await writeFile(lock, "");
    await work("a", { "a.txt": "a\n" });
    await isTold(fx.headId, "git failed while its work landed");
    expect(child("a").lifecycle).toBe("active");

    await rm(lock);
    fx.nodes.scheduler.kick(fx.headId);
    await becomes("a", "completed");
    expect(show(headBranch(), "a.txt")).toBe("a\n");
    const told = messagesTo(fx, fx.headId).filter((text) => text.includes("git failed"));
    expect(told).toHaveLength(1);
  });
});

// A head moves into a worktree before its agents build, unless its harness cannot copy a session.
describe("below a head without a worktree", () => {
  beforeEach(async () => {
    await fx.close();
    const harness = new FakeHarness({ off: { fork: "No forks here." } });
    fx = await createNodeFixture(harness, { headMode: "discuss" });
  });

  it("leaves the base branch alone and gives a dependent its dependency's files", async () => {
    fx.fake.script([HELD]);
    await propose({ title: "a" }, { title: "b", after: "a" });
    await work("a", { "a.txt": "a\n" });
    await becomes("a", "completed");
    await isTold(fx.headId, `is on branch \`${branchOf(child("a").id)}\``);
    expect(fx.repo.git("rev-parse", "main").trim()).toBe(fx.baseSha);
    await started("b");
    expect(existsSync(join(folder("b"), "a.txt"))).toBe(true);
  });

  it("does not start a dependent whose dependencies conflict, and names the files", async () => {
    fx.fake.script([HELD, HELD]);
    await propose(
      { title: "a" },
      { title: "b" },
      {
        title: "c",
        after: "a",
        waitsFor: [{ node: "b", need: "its part" }],
      },
    );
    await started("a");
    await started("b");
    await work("a", { "README.md": "from a\n" });
    await work("b", { "README.md": "from b\n" });
    await isTold(fx.headId, "conflicts with what this node starts from, in: README.md.");
    expect(child("c")).toMatchObject({ lifecycle: "active", sessionId: null });
  });
});
