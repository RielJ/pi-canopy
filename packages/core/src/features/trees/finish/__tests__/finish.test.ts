/** Complete, drop and reopen over HTTP, on a real git repo and the fake harness. */
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runGit } from "@/lib/git/run-git";
import {
  createBuildFixture,
  createRouteFixture,
  errorOf,
  eventually,
  HOLD,
  report,
  type RouteFixture,
  turn,
} from "../../__tests__/route-testing";
import { createListNodesTool } from "../../children/list-nodes";
import type { NewThread } from "../../records/thread-records";

let fx: RouteFixture;
afterEach(() => fx.close());

const post = (id: string, action: string, body: Record<string, unknown> = {}) =>
  fx.write("POST", `/threads/${id}/${action}`, body);

async function git(cwd: string, ...args: string[]): Promise<string> {
  const result = await runGit({ cwd, args });
  if (result.kind !== "ok") throw new Error(`git ${args.join(" ")} failed`);
  return result.stdout.trim();
}

/** A child whose first turn wrote text and is held, with an uncommitted file. */
async function working(id: string, fields: Partial<NewThread> = {}) {
  fx.child(id, fields);
  fx.fake.script([turn({ kind: "text", text: `Reply of ${id}.` }, HOLD)]);
  expect((await post(id, "start")).status).toBe(200);
  await eventually(() => expect(fx.messages(id)).toHaveLength(1));
  const path = folder(id);
  await writeFile(join(path, `${id}.txt`), `${id}\n`);
  return { path, branch: await git(path, "branch", "--show-current") };
}

/** `working`, then stopped by the user, so it is idle and not reminded. */
async function idle(id: string, fields: Partial<NewThread> = {}) {
  const at = await working(id, fields);
  expect((await post(id, "abort")).status).toBe(200);
  return at;
}

function folder(id: string): string {
  const path = fx.thread(id).worktreePath;
  if (path === null) throw new Error(`${id} has no worktree`);
  return path;
}

const headHears = (text: string) =>
  eventually(() => expect(fx.messages(fx.headId).join("\n---\n")).toContain(text));

/** Long enough for a wrong reminder to have been sent. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 50));

describe("complete", () => {
  it("lands the work, tells the parent the last reply and starts what waited", async () => {
    fx = await createBuildFixture();
    const { path, branch } = await idle("a");
    fx.child("b", { dependsOn: ["a"] });
    expect((await post("a", "complete", { requestId: "same" })).status).toBe(200);

    expect(fx.thread("a").lifecycle).toBe("completed");
    expect(await readFile(join(folder(fx.headId), "a.txt"), "utf8")).toBe("a\n");
    await headHears("Reply of a.");
    await eventually(() =>
      expect(fx.messages("b")).toContain(
        'Do b.\n\n[canopy] What the nodes you build on reported:\n\n1A "a" (a):\n\nReply of a.',
      ),
    );
    await eventually(() => expect(existsSync(path)).toBe(false));
    expect(await git(fx.repo.path, "show", `${branch}:a.txt`)).toBe("a");
    // Again: nothing changes, with the same request and with a new one.
    expect((await post("a", "complete", { requestId: "same" })).status).toBe(200);
    expect((await post("a", "complete")).status).toBe(200);
  });

  it("sends the user's summary instead of the reply", async () => {
    fx = await createBuildFixture();
    await idle("a");
    expect((await post("a", "complete", { summary: "Good enough." })).status).toBe(200);
    await headHears("Good enough.");
    expect(fx.messages(fx.headId).join("\n")).not.toContain("Reply of a.");
  });

  it("completes a blocked node, and starts what waited for it", async () => {
    fx = await createRouteFixture();
    fx.child("a");
    fx.child("b", { dependsOn: ["a"] });
    const call = { kind: "toolCall", name: "report", toolKind: "other", paths: [] } as const;
    const args = { result: "blocked", text: "No key." };
    fx.fake.script([turn({ ...call, args, output: "" })]);
    await post("a", "start");
    await headHears("blocked report from");
    await eventually(async () => expect((await post("a", "complete")).status).toBe(200));
    expect(fx.thread("a")).toMatchObject({ lifecycle: "completed", reportResult: "done" });
    await headHears("as done.\n\nNo key.");
    await eventually(() => expect(fx.thread("b").lifecycle).toBe("active"));
  });

  it("says what holds the node", async () => {
    fx = await createBuildFixture();
    await working("a");
    const running = await post("a", "complete");
    expect(running.status).toBe(409);
    expect(errorOf(running.json).message).toContain("turn is still running");
    await post("a", "abort");

    fx.child("below", { parentId: "a", dependsOn: ["a"] });
    const open = await post("a", "complete");
    expect(open.status).toBe(409);
    expect(errorOf(open.json).message).toContain('"below"');
    expect((await post("below", "complete")).status).toBe(409);
    expect((await post(fx.headId, "complete")).status).toBe(409);
    expect((await post("nope", "complete")).status).toBe(404);
    expect(fx.thread("a").lifecycle).toBe("active");
  });

  it("refuses while background work runs", async () => {
    fx = await createBuildFixture();
    fx.child("a");
    fx.fake.script([
      turn({ kind: "background", runId: "bg", runKind: "subagent", label: "Review" }),
    ]);
    await post("a", "start");
    await eventually(async () => {
      const { sessionId } = fx.session("a");
      expect(await fx.fake.activity({ sessionId })).toMatchObject({
        value: { kind: "background" },
      });
    });
    const refused = await post("a", "complete");
    expect(refused.status).toBe(409);
    expect(errorOf(refused.json).message).toContain("background work");
  });

  it("refuses while the conversation is compacted", async () => {
    fx = await createBuildFixture();
    await idle("a");
    fx.fake.startCompaction({ sessionId: fx.session("a").sessionId });
    const refused = await post("a", "complete");
    expect(refused.status).toBe(409);
    expect(errorOf(refused.json).message).toContain("compacted");
    expect(fx.thread("a").lifecycle).toBe("active");
  });

  it("names the files of a conflict, and the child is done once it resolved them", async () => {
    fx = await createBuildFixture();
    const { path } = await idle("a");
    await writeFile(join(path, "README.md"), "from a\n");
    const head = folder(fx.headId);
    await writeFile(join(head, "README.md"), "from head\n");
    await git(head, "add", "-A");
    await git(head, "commit", "-m", "head");

    fx.fake.script([turn(HOLD)]);
    const refused = await post("a", "complete");
    expect(refused.status).toBe(409);
    expect(errorOf(refused.json).details).toEqual({ files: ["README.md"] });
    expect(fx.thread("a").lifecycle).toBe("active");
    await eventually(() => expect(fx.messages("a").at(-1)).toContain("conflict markers"));

    await writeFile(join(folder("a"), "README.md"), "both\n");
    fx.fake.release({ sessionId: fx.session("a").sessionId });
    await eventually(() => expect(fx.thread("a").lifecycle).toBe("completed"));
    expect(await readFile(join(head, "README.md"), "utf8")).toBe("both\n");
    expect(await readFile(join(head, "a.txt"), "utf8")).toBe("a\n");
  });
});

describe("drop", () => {
  it("drops the node and what is open below it, and keeps the work on the branches", async () => {
    fx = await createRouteFixture();
    const a = await working("a");
    const below = await working("below", { parentId: "a" });
    fx.child("b", { afterId: "a", dependsOn: ["a"] });
    const { sessionId } = fx.session("a");
    expect((await post("a", "drop", { reason: "Wrong idea.", requestId: "same" })).status).toBe(
      200,
    );

    for (const id of ["a", "below"]) {
      expect(fx.thread(id)).toMatchObject({ lifecycle: "dropped", worktreePath: null });
    }
    for (const { path } of [a, below]) expect(existsSync(path)).toBe(false);
    expect(await git(fx.repo.path, "show", `${a.branch}:a.txt`)).toBe("a");
    expect(await git(fx.repo.path, "show", `${below.branch}:below.txt`)).toBe("below");
    expect(await fx.fake.activity({ sessionId })).toMatchObject({ value: { kind: "idle" } });
    await headHears("Wrong idea.");
    await eventually(() => expect(fx.messages("b")).toContain("Do b."));
    expect((await post("a", "drop", { requestId: "same" })).status).toBe(200);
    expect((await post("a", "drop")).status).toBe(200);
  });

  it("keeps what waited on a dropped draft waiting for the work before it", async () => {
    fx = await createRouteFixture();
    await working("1a");
    fx.child("2a", { afterId: "1a", dependsOn: ["1a"] });
    fx.child("3a", { afterId: "2a", dependsOn: ["2a"] });
    expect((await post("2a", "drop")).status).toBe(200);
    await pause();
    expect(fx.thread("3a")).toMatchObject({ lifecycle: "draft", dependsOn: ["2a", "1a"] });
    expect(fx.messages("3a")).toEqual([]);
  });

  it("does what the user chose with the nodes after it, and pauses what else needed it", async () => {
    fx = await createRouteFixture();
    await working("first");
    const after = (id: string, afterId: string) => fx.child(id, { afterId, dependsOn: [afterId] });
    after("second", "first");
    after("third", "second");
    after("fourth", "third");
    fx.child("other", { dependsOn: ["second"], needs: { second: "its colours" } });

    expect((await post("second", "drop", { after: "up" })).status).toBe(200);
    await pause();
    expect(fx.thread("third")).toMatchObject({
      lifecycle: "draft",
      afterId: "first",
      dependsOn: ["first"],
    });
    expect(fx.thread("other").lifecycle).toBe("draft");
    expect((await post("third", "drop", { after: "drop" })).status).toBe(200);
    expect(fx.thread("fourth").lifecycle).toBe("dropped");
    await headHears("They chose that the nodes after it take its place.");
    await headHears('"other" waited for 2A "second" (its colours)');
    await headHears('They chose to drop the nodes after it too: 4A "fourth".');
  });

  it("drops a draft, and refuses a head and a done node", async () => {
    fx = await createBuildFixture();
    await idle("a");
    fx.child("b", { dependsOn: ["a"] });
    expect((await post("b", "drop")).status).toBe(200);
    expect(fx.thread("b").lifecycle).toBe("dropped");
    expect((await post("a", "complete")).status).toBe(200);
    expect((await post("a", "drop")).status).toBe(409);
    expect((await post(fx.headId, "drop")).status).toBe(409);
  });
});

describe("reopen", () => {
  it("brings a dropped node back with its work, without a message", async () => {
    fx = await createBuildFixture();
    await working("a");
    await post("a", "drop");
    const heard = fx.messages("a").length;
    expect((await post("a", "reopen")).status).toBe(200);
    expect(fx.thread("a").lifecycle).toBe("active");
    expect(await readFile(join(folder("a"), "a.txt"), "utf8")).toBe("a\n");
    await pause();
    expect(fx.messages("a")).toHaveLength(heard);
    // Open already.
    expect((await post("a", "reopen")).status).toBe(200);
  });

  it("lands new work of a done node on top of what it landed", async () => {
    fx = await createBuildFixture();
    const { path } = await idle("a");
    await post("a", "complete");
    await eventually(() => expect(existsSync(path)).toBe(false));
    expect((await post("a", "reopen")).status).toBe(200);
    await writeFile(join(folder("a"), "more.txt"), "more\n");
    expect((await post("a", "complete")).status).toBe(200);
    expect(await readFile(join(folder(fx.headId), "a.txt"), "utf8")).toBe("a\n");
    expect(await readFile(join(folder(fx.headId), "more.txt"), "utf8")).toBe("more\n");
  });

  it("makes a dropped draft wait again", async () => {
    fx = await createRouteFixture();
    await working("a");
    fx.child("b", { dependsOn: ["a"] });
    await post("b", "drop");
    expect((await post("b", "reopen")).status).toBe(200);
    expect(fx.thread("b").lifecycle).toBe("draft");
  });

  it("tells the lead once when the nodes now wait for each other", async () => {
    fx = await createRouteFixture();
    await idle("l", { role: "lead" });
    // Accepted while z is dropped: l can finish without it.
    fx.child("w", { dependsOn: ["l"] });
    fx.child("z", {
      parentId: "l",
      dependsOn: ["w"],
      needs: { w: "its colours" },
      lifecycle: "dropped",
    });
    const nodes = async () => {
      const call = await createListNodesTool({ records: fx.records }).prepare({}, fx.headId);
      if (call.kind !== "ready") throw new Error("list_nodes: bad input");
      return call.run({ threadId: fx.headId, key: "k" }).result.text;
    };
    expect(await nodes()).not.toContain("stuck");
    fx.fake.script([{ steps: [HOLD], usage: null }]);
    expect((await post("z", "reopen")).status).toBe(200);
    expect((await post("z", "reopen")).status).toBe(200);
    expect(fx.thread("z").lifecycle).toBe("draft");

    const [l, w, z] = ["l", "w", "z"].map((id) => `${fx.thread(id).label} "${id}"`);
    const heard = () => fx.messages("l").filter((text) => text.includes("for ever"));
    await eventually(() => expect(heard()).toHaveLength(1));
    expect(heard()[0]).toContain(`The user reopened ${z}.`);
    expect(heard()[0]).toContain(`- ${z} waits for ${w} (its colours)`);
    expect(heard()[0]).toContain(`- ${w} waits for ${l}`);
    expect(heard()[0]).toContain(`- ${l} is done only when ${z} inside it is`);
    const [wId, zId] = ["w", "z"].map((id) => fx.thread(id).label);
    const text = await nodes();
    expect(text).toMatch(new RegExp(`${l} \\[.*stuck with (${wId}, ${zId}|${zId}, ${wId})`));
    expect(text.match(/stuck with/g)).toHaveLength(3);
    await pause();
    expect(heard()).toHaveLength(1);
    expect(fx.messages(fx.headId).join("\n")).not.toContain("for ever");
  });

  it("refuses below a dropped node, and in a closed or archived tree", async () => {
    fx = await createRouteFixture();
    await working("a");
    await working("below", { parentId: "a" });
    await post("a", "drop");
    expect((await post("below", "reopen")).status).toBe(409);
    fx.records.updateThread({ id: fx.headId, patch: { archived: true } });
    expect((await post("a", "reopen")).status).toBe(409);
    fx.records.updateThread({ id: fx.headId, patch: { archived: false } });
    expect((await post(fx.headId, "close-tree", { outcome: "done", force: true })).status).toBe(
      200,
    );
    expect((await post("a", "reopen")).status).toBe(409);
    expect(fx.thread("a").lifecycle).toBe("dropped");
  });
});

it("reminds a child that Close stopped after the tree reopens, not one the user stopped", async () => {
  fx = await createRouteFixture();
  await working("closed");
  await idle("stopped");
  const closed = await post(fx.headId, "close-tree", { outcome: "done", force: true });
  expect(closed.status).toBe(200);
  expect((await post(fx.headId, "reopen-tree")).status).toBe(200);
  await eventually(() =>
    expect(fx.messages("closed").join("\n")).toContain("Your turn ended without a report"),
  );
  await pause();
  expect(fx.messages("stopped")).toHaveLength(1);
});

it("does not repeat a report the parent has already", async () => {
  fx = await createBuildFixture();
  fx.child("a");
  // Reported, then stopped: it is held by its background work until the user finishes that.
  fx.fake.script([
    turn(report, { kind: "background", runId: "bg", runKind: "subagent", label: "Review" }),
  ]);
  await post("a", "start");
  await headHears("Done.");
  fx.fake.finishBackground({ sessionId: fx.session("a").sessionId, runId: "bg" });
  await eventually(() => expect(fx.thread("a").lifecycle).toBe("completed"));
  expect((await post("a", "complete")).status).toBe(200);
  await pause();
  expect(fx.messages(fx.headId).filter((text) => text.includes("Done."))).toHaveLength(1);
});
