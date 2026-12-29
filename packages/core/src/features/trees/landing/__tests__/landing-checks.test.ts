/** The project's checks before a child's work lands, on real repositories with scripted commands. */
import { existsSync } from "node:fs";
import { chmod, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CheckCommands, WorktreeSetup } from "@pi-canopy/shared/project-setup/project-setup";
import { RequestIdSchema } from "@pi-canopy/shared/route";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
import type { SessionId } from "@/features/harness/port/ids";
import { MAX_CHECK_NOTES } from "../../children/settle";
import { createCompleteNode } from "../../finish/complete-node";
import type { ThreadRecord } from "../../records/thread-records";
import {
  callTool,
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";
import type { TakeSlot } from "../landing-checks";

const HELD: ScriptedTurn = { steps: [{ kind: "hold" }], usage: null };
/** Fails while the folder has a file `broken`. */
const TYPECHECK = "if [ -f broken ]; then echo 'broken is not typed'; exit 2; fi";

let fx: NodeFixture;
let commands: CheckCommands;
/** What runs when a check gets its place in the queue. */
let onSlot: (signal: AbortSignal) => Promise<void>;
let setup: WorktreeSetup;
let slots: { load: string; isHeld: boolean }[];

const takeSlot: TakeSlot = async ({ load, signal }) => {
  const slot = { load, isHeld: true };
  slots.push(slot);
  await onSlot(signal);
  return async () => {
    slot.isHeld = false;
  };
};

beforeEach(async () => {
  commands = { typecheck: TYPECHECK };
  onSlot = async () => {};
  slots = [];
  setup = { install: null, copyFiles: [] };
  fx = await createNodeFixture(undefined, {
    checksOf: () => commands,
    takeSlot,
    checkLimitMs: 2000,
    setupOf: () => setup,
  });
});
afterEach(() => fx.close());

const eventually = (check: () => void) => vi.waitFor(check, { timeout: 8000 });

function child(title: string): ThreadRecord {
  const found = fx.records
    .listThreads({ treeId: fx.headId, archived: true })
    .find((thread) => thread.title === title);
  if (found === undefined) throw new Error(`no child ${title}`);
  return found;
}

function sessionOf(title: string): SessionId {
  const { sessionId } = child(title);
  if (sessionId === null) throw new Error(`${title} has no session`);
  return sessionId;
}

function folder(title: string): string {
  const { worktreePath } = child(title);
  if (worktreePath === null) throw new Error(`${title} has no worktree`);
  return worktreePath;
}

const headFolder = (): string => {
  const path = fx.worktreeRecords.get({ threadId: fx.headId, kind: "build" })?.path;
  if (path === undefined) throw new Error("the head has no worktree");
  return path;
};
const onHead = (file: string): boolean => {
  const branch = fx.worktreeRecords.get({ threadId: fx.headId, kind: "build" })?.branch;
  return fx.repo.git("ls-tree", "--name-only", `${branch}`).split("\n").includes(file);
};
const notesTo = (threadId: string) =>
  messagesTo(fx, threadId).filter((text) => text.includes("The project's checks fail"));
const toHead = () => messagesTo(fx, fx.headId).join("\n---\n");

async function start(...titles: string[]): Promise<void> {
  // One held turn per child. Every turn after that ends at once, the head's too: a message to a node
  // in a turn waits for its end.
  fx.fake.script(titles.map(() => HELD));
  await callTool(fx, {
    threadId: fx.headId,
    name: "propose_children",
    callId: `propose-${titles.join()}`,
    input: {
      children: titles.map((title) => ({ title, brief: `Do ${title}.`, mode: "build" })),
    },
  });
  for (const title of titles)
    await eventually(() => expect(messagesTo(fx, child(title).id)[0]).toMatch(`Do ${title}.`));
}

/** The child writes the files, reports done and ends its turn. The head only reads the report. */
async function finish(title: string, ...files: string[]): Promise<void> {
  for (const file of files) await writeFile(join(folder(title), file), `${title}\n`);
  await callTool(fx, {
    threadId: child(title).id,
    name: "report",
    callId: `report-${title}`,
    input: { result: "done", text: `${title} is written.` },
  });
  fx.fake.release({ sessionId: sessionOf(title) });
}

const isDone = (title: string) =>
  eventually(() => expect(child(title).lifecycle).toBe("completed"));

const completeNode = () =>
  createCompleteNode({
    ...fx.nodes,
    records: fx.records,
    worktrees: fx.worktrees,
    log: fx.log,
    summaryOf: async () => ({ ok: true, value: undefined }),
  });

/** A check that needs `.deps`, a file git ignores, as installed packages are. */
async function needDeps(): Promise<void> {
  await writeFile(join(fx.repo.path, ".git", "info", "exclude"), ".deps\n");
  commands = { typecheck: `[ -f .deps ] || exit 127; ${TYPECHECK}` };
}

async function breakHead(): Promise<void> {
  await writeFile(join(headFolder(), "broken"), "old\n");
  fx.repo.git("-C", headFolder(), "add", "broken");
  fx.repo.git("-C", headFolder(), "commit", "--quiet", "-m", "broken");
}

describe("checks before a landing", () => {
  it("keeps failing work off the branch above, says why, and lands it once fixed", async () => {
    await start("a");
    // The head's turn for the report, then the child's turn for the note.
    fx.fake.script([{ steps: [], usage: null }, HELD]);
    await finish("a", "a.txt", "broken");
    await eventually(() => expect(notesTo(child("a").id)).toHaveLength(1));
    expect(notesTo(child("a").id)[0]).toContain(
      `\`${TYPECHECK}\` ended with exit code 2. The end of its output:\n\n\`\`\`\nbroken is not typed`,
    );
    expect(onHead("a.txt")).toBe(false);

    await rm(join(folder("a"), "broken"));
    fx.fake.release({ sessionId: sessionOf("a") });
    await isDone("a");
    expect([onHead("a.txt"), onHead("broken")]).toEqual([true, false]);
    expect(slots.every(({ load, isHeld }) => load === "part" && !isHeld)).toBe(true);
  });

  it("lands without a place in the queue when the project has no checks", async () => {
    commands = {};
    await start("a");
    await finish("a", "broken");
    await isDone("a");
    expect(slots).toEqual([]);
    expect(toHead()).not.toContain("checks");
  });

  it("runs the full tests only for a lead, on the work of the nodes below it", async () => {
    commands = { typecheck: "true", test: "if [ -f broken ]; then exit 1; fi" };
    await start("a", "lead");
    await finish("a", "a.txt", "broken");
    await isDone("a");
    expect(slots.map(({ load }) => load)).toEqual(["part"]);

    fx.records.createThread({
      id: "below",
      treeId: fx.headId,
      parentId: child("lead").id,
      kind: "fork",
      title: "below",
      mode: "build",
      lifecycle: "completed",
    });
    await finish("lead", "lead.txt");
    await isDone("lead");
    expect(slots.map(({ load }) => load)).toEqual(["part", "full"]);
    // `broken` came from the head's branch, so it does not hold the lead up.
    await eventually(() => expect(toHead()).toContain("already failed on"));
  });

  it("does not hold a node up for what already failed above it", async () => {
    setup = { install: "touch .deps", copyFiles: [] };
    await needDeps();
    await start("a");
    await breakHead();
    // The folder above is not what is judged: only its branch is.
    await rm(join(headFolder(), ".deps"), { force: true });
    await finish("a", "a.txt");
    await isDone("a");
    expect(onHead("a.txt")).toBe(true);
    await eventually(() => expect(toHead()).toContain("already failed on"));
    expect(toHead()).toContain("can hide an error of this node");
    expect(fx.repo.git("worktree", "list")).not.toContain("scratch");
  });

  it("holds a node up when the check cannot run without its work", async () => {
    await needDeps();
    await start("a");
    fx.fake.script([{ steps: [], usage: null }, HELD]);
    await finish("a", ".deps", "broken");
    await eventually(() => expect(notesTo(child("a").id)).toHaveLength(1));
    expect([child("a").lifecycle, onHead("broken")]).toEqual(["active", false]);
  });

  it("holds a node up for an error of its own when the branch above fails too", async () => {
    // As `make` does, both failures end with the same code.
    commands = {
      typecheck:
        'e=0; for f in broken mine; do [ -f $f ] && echo "$PWD/$f.ts:$RANDOM:5 bad" && e=2; done; exit $e',
    };
    await start("a");
    await breakHead();
    fx.fake.script([{ steps: [], usage: null }, HELD]);
    await finish("a", "mine");
    await eventually(() => expect(notesTo(child("a").id)).toHaveLength(1));
    expect(notesTo(child("a").id)[0]).toContain("fails on the branch above too");
    expect(onHead("mine")).toBe(false);

    await rm(join(folder("a"), "mine"));
    await writeFile(join(folder("a"), "a.txt"), "a\n");
    fx.fake.release({ sessionId: sessionOf("a") });
    await isDone("a");
    expect(onHead("a.txt")).toBe(true);
  });

  it.each([
    ["only in a count", 'n=1; [ -f mine ] && n=4; echo "$n lint errors, 0 allowed"; exit 1'],
    [
      "only far along a line",
      'printf "Not formatted: %0400d" 0; [ -f mine ] && printf " mine"; echo; exit 1',
    ],
    ["only in a file's count", 'n=1; [ -f mine ] && n=4; echo "src/a.ts:$n"; exit 1'],
    ["only after the time limit", "echo started; sleep 30"],
    ["only after it was killed", "echo started; kill -9 $$"],
  ])("holds a node up when its error shows %s", async (_where, typecheck) => {
    commands = { typecheck };
    await start("a");
    fx.fake.script([{ steps: [], usage: null }, HELD]);
    await finish("a", "mine");
    await eventually(() => expect(notesTo(child("a").id)).toHaveLength(1));
    expect(onHead("mine")).toBe(false);
  });

  it("leaves no folder behind when a check made one read-only", async () => {
    commands = { typecheck: "mkdir -p cache/m && touch cache/m/x && chmod 555 cache/m; exit 1" };
    await writeFile(join(fx.repo.path, ".git", "info", "exclude"), "cache\n");
    await start("a");
    await finish("a", "a.txt");
    await isDone("a");
    expect(fx.repo.git("worktree", "list")).not.toContain("scratch");
    expect(existsSync(join(fx.dataDir, "scratch", fx.headId, `checks-${child("a").id}`))).toBe(
      false,
    );
    await chmod(join(folder("a"), "cache", "m"), 0o755);
  });

  it("names the failing check when the folder above has uncommitted changes", async () => {
    await start("a");
    await breakHead();
    await writeFile(join(headFolder(), "README.md"), "half done\n");
    await finish("a", "a.txt");
    await isDone("a");
    expect(onHead("a.txt")).toBe(false);
    await eventually(() => expect(toHead()).toContain("has uncommitted changes"));
    expect(toHead()).toContain(`\`${TYPECHECK}\` fails on it`);
  });

  it("checks again when the branch above moved during a check", async () => {
    await start("a");
    onSlot = async () => {
      onSlot = async () => {};
      await writeFile(join(headFolder(), "broken"), "new\n");
      fx.repo.git("-C", headFolder(), "add", "broken");
      fx.repo.git("-C", headFolder(), "commit", "--quiet", "-m", "meanwhile");
    };
    await finish("a", "a.txt");
    await isDone("a");
    // The first check passed; the second one saw the commit that came in between.
    expect(slots).toHaveLength(2);
    await eventually(() => expect(toHead()).toContain("already failed on"));
  });

  it("stops a check that hangs, with everything it started", async () => {
    // Only with the node's work: what hangs above it too does not hold it up.
    commands = {
      typecheck: "if [ -f a.txt ]; then sleep 30 & echo $! > ../hung.pid; wait; fi",
    };
    await start("a");
    await finish("a", "a.txt");
    await eventually(() =>
      expect(notesTo(child("a").id)[0]).toContain("was stopped after 2 s and printed nothing"),
    );
    expect(onHead("a.txt")).toBe(false);
    const pid = fx.repo.git("-C", folder("a"), "rev-parse", "--show-toplevel").trim();
    const { readFile } = await import("node:fs/promises");
    const hung = Number(await readFile(join(pid, "..", "hung.pid"), "utf8"));
    expect(() => process.kill(hung, 0)).toThrow("ESRCH");
  });

  it("lands nothing when canopy stops during a check, and checks again after", async () => {
    commands = { typecheck: "sleep 1" };
    await start("a");
    const checking = Promise.withResolvers<void>();
    onSlot = async () => checking.resolve();
    await finish("a", "a.txt");
    await checking.promise;
    await fx.nodes.stop();
    expect([child("a").lifecycle, onHead("a.txt")]).toEqual(["active", false]);

    commands = { typecheck: TYPECHECK };
    const second = await fx.restart();
    second.nodes.start();
    await isDone("a");
    expect(slots).toHaveLength(2);
    expect(onHead("a.txt")).toBe(true);
  });

  it("never lands a node that was dropped during its check", async () => {
    commands = { typecheck: "sleep 1" };
    await start("a");
    const checking = Promise.withResolvers<void>();
    onSlot = async () => checking.resolve();
    await finish("a", "a.txt");
    await checking.promise;
    fx.records.updateThread({ id: child("a").id, patch: { lifecycle: "dropped" } });
    await eventually(() => expect(slots[0]?.isHeld).toBe(false));
    await fx.nodes.stop();
    expect(onHead("a.txt")).toBe(false);
  });

  it("asks the lead after the last note, and merges anyway with a reason", async () => {
    const turns = Array.from({ length: MAX_CHECK_NOTES }, () => ({ steps: [], usage: null }));
    await start("a");
    const early = { name: "merge_anyway", input: { threadId: "a", reason: "Known." } };
    expect(await callTool(fx, { threadId: fx.headId, callId: "early", ...early })).toMatchObject({
      kind: "error",
    });
    fx.fake.script(turns);
    await finish("a", "a.txt", "broken");
    await eventually(() => expect(toHead()).toContain("still fail on its work after 3 notes"));
    expect(notesTo(child("a").id)).toHaveLength(MAX_CHECK_NOTES);
    // A kick asks again; the same work is not checked twice.
    const checked = slots.length;
    fx.nodes.scheduler.kick(fx.headId);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect([slots.length, child("a").lifecycle]).toEqual([checked, "active"]);

    await callTool(fx, { threadId: fx.headId, callId: "late", ...early });
    await isDone("a");
    expect(onHead("broken")).toBe(true);
    const rows = fx.store.db.prepare("SELECT result, detail FROM landing_checks").all();
    expect(rows.at(-1)).toEqual({ result: "forced", detail: "Known." });
  });

  it("takes the user's word over the checks, and tells the parent", async () => {
    await start("a");
    await writeFile(join(folder("a"), "broken"), "a\n");
    fx.fake.release({ sessionId: sessionOf("a") });
    const complete = completeNode();
    await vi.waitFor(
      () => complete(child("a").id, { requestId: RequestIdSchema.parse("r1"), summary: "Good." }),
      8000,
    );
    expect([child("a").lifecycle, slots]).toEqual(["completed", []]);
    await eventually(() => expect(toHead()).toContain("without the project's checks"));
    expect(existsSync(join(headFolder(), "broken"))).toBe(true);
  });

  it("stops a check that waits for the machine when the user marks its node done", async () => {
    onSlot = (signal) =>
      new Promise((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
    await start("a");
    await finish("a", "broken");
    await eventually(() => expect(slots).toHaveLength(1));
    const request = { requestId: RequestIdSchema.parse("r1"), summary: "Good." };
    await completeNode()(child("a").id, request);
    expect([child("a").lifecycle, onHead("broken")]).toEqual(["completed", true]);
    expect(notesTo(child("a").id)).toEqual([]);
  });
});
