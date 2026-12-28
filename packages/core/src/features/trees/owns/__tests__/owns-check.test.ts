/** Changes to files another node owns, over real git worktrees and the fake harness. */
import { execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { JsonObject } from "@pi-canopy/shared/json";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptedStep, ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { TEST_GIT_ENV } from "@/lib/git/test-git-env";
import type { ThreadRecord } from "../../records/thread-records";
import {
  callTool,
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";
import { ownersFor, ownsHits } from "../owns-check";

const HOLD: ScriptedStep = { kind: "hold" };
const holding: ScriptedTurn = { steps: [HOLD], usage: null };
const eventually = (check: () => void) => vi.waitFor(check, { timeout: 5000 });

let fx: NodeFixture;
beforeEach(async () => {
  fx = await createNodeFixture();
});
afterEach(() => fx.close());

function child(title: string): ThreadRecord {
  const found = fx.records
    .listThreads({ treeId: fx.headId, archived: true })
    .find((each) => each.title === title);
  if (found === undefined) throw new Error(`no child ${title}`);
  return found;
}
const build = (title: string, more: JsonObject = {}): JsonObject => ({
  title,
  brief: `Do ${title}.`,
  mode: "build",
  ...more,
});
/** Proposes the children and waits until each works in its worktree. */
async function start(...children: JsonObject[]): Promise<void> {
  fx.fake.script(children.map(() => holding));
  await callTool(fx, {
    threadId: fx.headId,
    name: "propose_children",
    callId: "propose",
    input: { children },
  });
  await eventually(() => {
    for (const { title } of children) {
      expect(messagesTo(fx, child(String(title)).id)).toHaveLength(1);
    }
  });
}
function folderOf(threadId: string): string {
  const path = fx.records.getThread(threadId)?.worktreePath;
  if (path === null || path === undefined) throw new Error(`${threadId} has no worktree`);
  return path;
}
async function write(threadId: string, path: string): Promise<void> {
  const file = join(folderOf(threadId), path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${threadId}\n`);
}
function commit(threadId: string): void {
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: folderOf(threadId), env: TEST_GIT_ENV });
  git("add", "-A");
  git("commit", "--quiet", "--no-gpg-sign", "-m", "work");
}
const report = (title: string) =>
  callTool(fx, {
    threadId: child(title).id,
    name: "report",
    callId: `report-${title}`,
    input: { result: "done", text: "Done." },
  });
function release(threadId: string): void {
  const sessionId = fx.records.getThread(threadId)?.sessionId;
  if (sessionId == null) throw new Error(`${threadId} has no session`);
  fx.fake.release({ sessionId });
}
const say = async (threadId: string, text: string) => {
  fx.nodes.outbox.post({ key: `say:${threadId}:${text}`, threadId, text });
  await fx.nodes.outbox.flush(fx.headId);
};
const notices = () =>
  fx.store.db.prepare("SELECT path, owner_id FROM owns_notices ORDER BY path").all();

describe("changes to files another node owns", () => {
  it("are told to the owner once, with its next message, and do not hold up the writer", async () => {
    await start(build("w", { owns: ["src/w"] }), build("o", { owns: ["src/o"] }));
    const [writer, owner] = [child("w").id, child("o").id];
    await write(writer, "src/w/mine.ts");
    await write(writer, "src/o/committed.ts");
    commit(writer);
    await write(writer, "src/o/new file.ts");
    await report("w");
    release(writer);
    await eventually(() => expect(child("w").lifecycle).toBe("completed"));
    expect(messagesTo(fx, owner)).toHaveLength(1);

    fx.fake.script([holding]);
    release(owner);
    await say(owner, "Go on.");
    await eventually(() => {
      const told = messagesTo(fx, owner).filter((text) => text.includes("files you own"));
      expect(told).toHaveLength(1);
      expect(told[0]).toContain(`\`src/o/committed.ts\` by #${child("w").number} "w" (${writer})`);
      expect(told[0]).toContain("`src/o/new file.ts`");
      expect(told[0]).not.toContain("mine.ts");
    });
    await say(owner, "And again.");
    expect(messagesTo(fx, owner).filter((text) => text.includes("files you own"))).toHaveLength(1);
  });

  it("are told to a writer that goes on", async () => {
    await start(build("w"), build("o", { owns: ["src/o"] }));
    await write(child("w").id, "src/o/a.ts");
    fx.fake.script([holding]);
    release(child("w").id);
    // It did not report, so it is reminded; the notice rides on that message.
    await eventually(() => expect(messagesTo(fx, child("w").id)).toHaveLength(2));
    const [, second] = messagesTo(fx, child("w").id);
    expect(second).toContain(`\`src/o/a.ts\`: #${child("o").number} "o" (${child("o").id})`);
    expect(second).toContain("Your turn ended without a report");
  });

  it("are found for a head, without the work that landed on its branch", async () => {
    await start(build("landed"), build("o", { owns: ["src/o"] }));
    await write(child("landed").id, "src/o/landed.ts");
    await report("landed");
    release(child("landed").id);
    await eventually(() => expect(child("landed").lifecycle).toBe("completed"));
    await vi.waitFor(async () => expect(await fx.nodes.sessions.isQuiet(fx.headId)).toBe(true));
    fx.fake.script([holding]);
    await say(fx.headId, "Work.");
    await write(fx.headId, "src/o/head.ts");
    commit(fx.headId);
    release(fx.headId);
    await eventually(() =>
      expect(notices().map((row) => row["path"])).toEqual(["src/o/head.ts", "src/o/landed.ts"]),
    );
    const writers = fx.store.db.prepare("SELECT writer_id FROM owns_notices ORDER BY path").all();
    expect(writers.map((row) => row["writer_id"])).toEqual([fx.headId, child("landed").id]);
  });

  it("do not keep a node open when git fails", async () => {
    await start(build("w"), build("o", { owns: ["src/o"] }));
    const recordOf = fx.worktrees.recordOf.bind(fx.worktrees);
    vi.spyOn(fx.worktrees, "recordOf").mockImplementation((args) => {
      const record = recordOf(args);
      // No such commit, so git cannot tell what changed since.
      return record === undefined ? undefined : { ...record, baseSha: "0".repeat(40) };
    });
    const warn = vi.spyOn(fx.log, "warn");
    await report("w");
    release(child("w").id);
    await eventually(() => expect(child("w").lifecycle).toBe("completed"));
    expect(warn.mock.calls.map(([, message]) => message)).toContain(
      "checking a node's owns failed",
    );
  });
});

describe("who owns a path", () => {
  const node = (id: string, parentId: string | null, owns: string[], more = {}) => ({
    id,
    parentId,
    owns,
    lifecycle: "active" as const,
    archived: false,
    ...more,
  });

  it("leaves out the nodes above, the settled ones and the writer", () => {
    const writer = node("w", "lead", ["src"]);
    const members = [
      node("head", null, []),
      node("lead", "head", ["src"]),
      writer,
      node("done", "lead", ["src"], { lifecycle: "completed" }),
      node("waits", "lead", ["src"], { lifecycle: "draft" }),
    ];
    expect(ownersFor(writer, members).map((each) => each.id)).toEqual(["waits"]);
  });

  it("counts whole path segments, and what the writer gave to its child", () => {
    const writer = node("w", null, ["src"]);
    const given = node("c", "w", ["src/a"]);
    const other = node("o", null, ["src", "docs"]);
    const files = ["src/a/x.ts", "src/ab.ts", "docs/y.md"];
    expect(ownsHits(writer, [given, other], files)).toEqual([
      { path: "src/a/x.ts", ownerId: "c" },
      { path: "docs/y.md", ownerId: "o" },
    ]);
  });
});
