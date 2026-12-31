/** A lead adds, edits and removes children, and canopy starts them in waves on the fake harness. */
import type { JsonObject } from "@pi-canopy/shared/json";
import { DEFAULT_BUILD_CAP } from "@pi-canopy/shared/settings/project-settings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
import type { RecordChange, ThreadRecord } from "../../records/thread-records";
import {
  callTool,
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";

/** A turn that runs until the test releases or aborts it. */
const HELD: ScriptedTurn = { steps: [{ kind: "hold" }], usage: null };

let fx: NodeFixture;
let calls = 0;
let limit = DEFAULT_BUILD_CAP;
beforeEach(async () => {
  limit = DEFAULT_BUILD_CAP;
  fx = await createNodeFixture(undefined, { limitOf: () => limit });
  calls = 0;
});
afterEach(() => fx.close());

const call = (name: string, input: JsonObject, threadId = fx.headId) =>
  callTool(fx, { threadId, name, input, callId: `c${(calls += 1)}` });

const talk = (title: string, more: JsonObject = {}): JsonObject => ({
  title,
  brief: `Do ${title}.`,
  mode: "discuss",
  ...more,
});

function child(title: string): ThreadRecord {
  const found = fx.records
    .listThreads({ treeId: fx.headId, archived: true })
    .find((thread) => thread.title === title);
  if (found === undefined) throw new Error(`no child ${title}`);
  return found;
}

const states = (...titles: string[]) => titles.map((title) => child(title).lifecycle);

/** What settling does to the record, then the kick that follows it. */
function finish(title: string): void {
  fx.records.updateThread({ id: child(title).id, patch: { lifecycle: "completed" } });
  fx.nodes.scheduler.kick(fx.headId);
}

// Longer than the default 1 s: starting several agents at once takes that long on a busy machine.
const started = (title: string) =>
  vi.waitFor(() => expect(messagesTo(fx, child(title).id)).toEqual([`Do ${title}.`]), {
    timeout: 4000,
  });

describe("propose_children", () => {
  it("creates the records and starts the ones with nothing to wait for", async () => {
    const seen: RecordChange[] = [];
    fx.records.onChange((change) => seen.push(change));
    fx.fake.script([
      {
        steps: [
          {
            kind: "toolCall",
            name: "propose_children",
            toolKind: "other",
            paths: [],
            args: {
              children: [
                talk("After", { after: "Code" }),
                { title: "Code", brief: "Do Code.", mode: "build", owns: ["./src/auth/"] },
                talk("Lead", { mode: "build", lead: true }),
              ],
            },
            output: "",
          },
        ],
        usage: null,
      },
      HELD,
      HELD,
    ]);
    fx.nodes.outbox.post({ key: "go", threadId: fx.headId, text: "Go." });
    await fx.nodes.outbox.flush(fx.headId);

    await vi.waitFor(() =>
      expect(states("After", "Code", "Lead")).toEqual(["draft", "active", "active"]),
    );
    await started("Code");
    await started("Lead");
    expect(child("Code")).toMatchObject({
      parentId: fx.headId,
      role: "build",
      mode: "build",
      owns: ["src/auth"],
      messageCount: 1,
    });
    expect(child("Lead").role).toBe("lead");
    expect(child("After")).toMatchObject({ role: "discuss", dependsOn: [child("Code").id] });
    expect(child("After").sessionId).toBeNull();
    const code = fx.fake.store.sessions.get(child("Code").sessionId ?? fail());
    expect(code?.cwd).toBe(child("Code").worktreePath);
    // A build lead writes too, so it gets a worktree of its own.
    const lead = fx.fake.store.sessions.get(child("Lead").sessionId ?? fail());
    expect(child("Lead").worktreePath).not.toBeNull();
    expect(lead?.cwd).toBe(child("Lead").worktreePath);
    for (const title of ["After", "Code", "Lead"]) {
      expect(seen).toContainEqual({ kind: "thread", id: child(title).id });
    }
  });

  it("starts at most the build limit, and the next when one is done", async () => {
    fx.fake.script(Array.from({ length: DEFAULT_BUILD_CAP + 1 }, () => HELD));
    const titles = Array.from({ length: DEFAULT_BUILD_CAP + 2 }, (_, index) => `n${index}`);
    const result = await call("propose_children", { children: titles.map((title) => talk(title)) });
    expect(result.text).toContain('"n6": queued: the project\'s build limit is reached');
    expect(states("n5", "n6", "n7")).toEqual(["active", "draft", "draft"]);
    finish("n0");
    expect(states("n6", "n7")).toEqual(["active", "draft"]);
    await started("n6");
  });

  it("starts the waiting children when the build limit is raised", async () => {
    limit = 1;
    fx.fake.script([HELD, HELD, HELD]);
    await call("propose_children", { children: [talk("a"), talk("b"), talk("c")] });
    expect(states("a", "b", "c")).toEqual(["active", "draft", "draft"]);
    limit = 3;
    fx.nodes.scheduler.kickAll();
    expect(states("a", "b", "c")).toEqual(["active", "active", "active"]);
    await started("c");
  });

  it("starts a dependent when its sibling is done, and nothing behind it", async () => {
    fx.fake.script([HELD, HELD]);
    await call("propose_children", {
      children: [talk("a"), talk("b", { after: "a" }), talk("c", { after: "b" })],
    });
    expect(states("a", "b", "c")).toEqual(["active", "draft", "draft"]);
    finish("a");
    expect(states("b", "c")).toEqual(["active", "draft"]);
    await started("b");
  });

  it.each(["a", "#2", "2", "1a", "1A"])(
    "waits for a child of an earlier call, named as %s",
    async (ref) => {
      fx.fake.script([HELD, HELD]);
      // An ID wins over a node with that title.
      await call("propose_children", { children: [talk("a"), talk("1A")] });
      const result = await call("propose_children", { children: [talk("b", { after: ref })] });
      expect(result.text).toContain('- 2A "b": waits on 1A "a"');
    },
  );

  it("inserts a child before one that has not started", async () => {
    fx.fake.script([HELD, HELD]);
    await call("propose_children", { children: [talk("a"), talk("b", { after: "a" })] });
    const { label } = child("b");
    await call("propose_children", { children: [talk("x", { before: "b" })] });
    expect(child("x")).toMatchObject({ afterId: child("a").id, dependsOn: [child("a").id] });
    expect(child("b")).toMatchObject({
      label,
      afterId: child("x").id,
      dependsOn: [child("x").id],
    });
    finish("a");
    expect(states("x", "b")).toEqual(["active", "draft"]);
  });

  it("puts what it needs from another node in the brief, and keeps its own place", async () => {
    fx.fake.script([HELD, HELD]);
    await call("propose_children", {
      children: [
        talk("a"),
        talk("b", { independent: true, waitsFor: [{ node: "a", need: "the colour file" }] }),
      ],
    });
    expect(child("b")).toMatchObject({ afterId: null, lifecycle: "draft" });
    finish("a");
    await vi.waitFor(() =>
      expect(messagesTo(fx, child("b").id)).toEqual([expect.stringContaining(": the colour file")]),
    );
  });

  it("holds a waiting node again when a node it waited for is reopened", async () => {
    fx.fake.script([HELD, HELD, HELD]);
    await call("propose_children", {
      children: [
        talk("a"),
        talk("c"),
        talk("b", { after: "a", waitsFor: [{ node: "c", need: "its part" }] }),
      ],
    });
    finish("a");
    fx.records.updateThread({ id: child("a").id, patch: { lifecycle: "active" } });
    finish("c");
    expect(states("b")).toEqual(["draft"]);
    finish("a");
    expect(states("b")).toEqual(["active"]);
  });

  it.each([
    [
      "a cycle",
      [talk("a", { after: "b" }), talk("b", { after: "a" }), talk("c")],
      "These children wait on each other: a, b.",
    ],
    ["itself", [talk("a", { after: "a" })], '"a" cannot wait on itself.'],
    [
      "an unknown title",
      [talk("a", { after: "z" })],
      '"a": no node is "z". Use an ID from list_nodes, or the exact title of a child in this call.',
    ],
  ])("refuses %s and adds nothing", async (_name, children, text) => {
    expect(await call("propose_children", { children })).toEqual({ kind: "error", text });
    expect(fx.records.listThreads({ treeId: fx.headId })).toHaveLength(1);
  });

  it("tells the parent when a child cannot start, and tries again later", async () => {
    await fx.nodes.sessions.ensureSession(fx.headId);
    fx.started.mockRejectedValueOnce(new Error("no host"));
    fx.fake.script([HELD, HELD]);
    await call("propose_children", { children: [talk("a")] });
    await vi.waitFor(() =>
      expect(messagesTo(fx, fx.headId)).toEqual([expect.stringContaining("no host")]),
    );
    expect(child("a").sessionId).toBeNull();
    fx.nodes.scheduler.kick(fx.headId);
    await started("a");
  });

  it("sends a brief a stopped server left behind", async () => {
    await fx.nodes.sessions.ensureSession(fx.headId);
    fx.started.mockRejectedValueOnce(new Error("no host"));
    await call("propose_children", { children: [talk("a")] });
    await fx.nodes.stop();
    const after = await fx.restart();
    after.fake.script([HELD]);
    after.nodes.start();
    await vi.waitFor(() =>
      expect(messagesTo({ ...fx, fake: after.fake }, child("a").id)).toEqual(["Do a."]),
    );
  });
});

describe("list_nodes", () => {
  it("shows the nodes below the caller as the graph does", async () => {
    fx.fake.script([HELD, HELD, HELD]);
    await call("propose_children", {
      children: [
        talk("a", { lead: true }),
        talk("z", { independent: true }),
        talk("b", { after: "a", waitsFor: [{ node: "z", need: "the file" }] }),
        talk("c", { after: "b" }),
        talk("early", { after: "a" }),
        talk("d", { after: "z", waitsFor: [{ node: "c", need: "its colours" }] }),
      ],
    });
    await started("a");
    await call(
      "propose_children",
      { children: [talk("inside", { independent: true, waitsFor: [{ node: "1B", need: "it" }] })] },
      child("a").id,
    );
    await call("update_node", { threadId: "early", startEarly: true });
    await call("remove_node", { threadId: "c", reason: "Not needed." });
    expect((await call("list_nodes", {})).text.split("\n")).toEqual([
      '- 1A "a" [started; row 1]',
      '  - 1A.2A "inside" [waiting; row 2; waits for 1B (it)]',
      '- 2A "b" [waiting; row 2; after 1A; waits for 1B (the file)]',
      '- 3A "c" [dropped; row 3; after 2A]',
      '- 2B "early" [started; row 2; after 1A (started early)]',
      '- 1B "z" [started; row 1]',
      '- 4A "d" [paused: needs 3A "c" (its colours), which is dropped; row 4; after 1B]',
    ]);
  });
});

describe("remove_node", () => {
  /** The open question on the head. */
  const question = () => {
    const [card, second] = fx.nodes.waits.cardsOf(fx.headId);
    if (card?.kind !== "prompt" || second !== undefined) throw new Error("expected one card");
    return card;
  };
  const say = (value: boolean) =>
    fx.nodes.answers.answer({ cardId: question().id, answer: { kind: "confirm", value } });
  const toldHead = (text: string) =>
    vi.waitFor(() => expect(messagesTo(fx, fx.headId).at(-1)).toContain(text));

  it("asks first, then stops a started node's run and starts what waited on it", async () => {
    fx.fake.script([HELD, HELD]);
    await call("propose_children", { children: [talk("a"), talk("b", { after: "a" })] });
    await started("a");
    const sessionId = child("a").sessionId ?? fail();
    expect(await fx.fake.activity({ sessionId })).toMatchObject({ value: { kind: "running" } });

    for (const reason of ["Not needed.", "Really."]) {
      expect(await call("remove_node", { threadId: child("a").id, reason })).toMatchObject({
        kind: "ok",
        text: expect.stringContaining("End your turn"),
      });
    }
    expect(question()).toMatchObject({
      origin: "canopy",
      prompt: {
        kind: "confirm",
        title: 'Remove "a"?',
        message: 'Why: Not needed.\n\nThese stop and are removed:\n- "a" (started)',
      },
    });
    expect(states("a", "b")).toEqual(["active", "draft"]);
    expect(fx.nodes.waits.isParked(fx.headId)).toBe(true);

    expect(await say(true)).toMatchObject({ delivery: "queued" });
    expect(states("a", "b")).toEqual(["dropped", "active"]);
    await toldHead('The user agreed. Removed 1A "a".\nStopped: 1A "a".\nStarted: 2A "b".');
    expect(await fx.fake.activity({ sessionId })).toEqual({ ok: true, value: { kind: "idle" } });
    await started("b");
    expect(await call("remove_node", { threadId: "a", reason: "Again." })).toEqual({
      kind: "error",
      text: '1A "a" is already dropped; it cannot change.',
    });
  });

  it("asks when only a node below the target has started, and changes nothing on a no", async () => {
    fx.fake.script([HELD]);
    await call("propose_children", { children: [talk("a", { lead: true })] });
    await started("a");
    await call("propose_children", { children: [talk("below")] }, child("a").id);
    fx.records.updateThread({ id: child("a").id, patch: { lifecycle: "draft" } });
    await call("remove_node", { threadId: "a", reason: "Not needed." });
    expect(question().prompt).toMatchObject({
      message: expect.stringContaining('- "a" (waiting)\n- "below" (started)'),
    });
    await say(false);
    await toldHead('The user said no: 1A "a" is not removed.');
    expect(states("a", "below")).not.toContain("dropped");
    expect(fx.nodes.waits.isParked(fx.headId)).toBe(false);
  });

  it("tells the lead when the node was done before the answer", async () => {
    fx.fake.script([HELD]);
    await call("propose_children", { children: [talk("a")] });
    await started("a");
    await call("remove_node", { threadId: "a", reason: "Not needed." });
    finish("a");
    await say(true);
    await toldHead('nothing changed. 1A "a" is already done; it cannot change.');
    expect(states("a")).toEqual(["completed"]);
  });

  it("removes a node that waits without a question, and never starts it", async () => {
    fx.fake.script([HELD]);
    await call("propose_children", { children: [talk("a"), talk("b", { after: "a" })] });
    await started("a");
    expect(await call("remove_node", { threadId: "b", reason: "Not needed." })).toEqual({
      kind: "ok",
      text: 'Removed 2A "b".',
    });
    expect(fx.nodes.waits.cardsOf(fx.headId)).toEqual([]);
    finish("a");
    await fx.nodes.outbox.flush(fx.headId);
    expect(messagesTo(fx, child("b").id)).toEqual([]);
    expect(states("b")).toEqual(["dropped"]);
  });

  it("passes on what the removed nodes still waited for", async () => {
    fx.fake.script([HELD, HELD]);
    await call("propose_children", {
      children: [
        talk("1A"),
        talk("2A", { after: "1A" }),
        talk("3A", { after: "2A" }),
        talk("4A", { after: "3A" }),
      ],
    });
    await started("1A");
    await call("remove_node", { threadId: "2A", reason: "Not needed." });
    expect(states("1A", "2A", "3A")).toEqual(["active", "dropped", "draft"]);
    expect(child("3A").dependsOn).toEqual([child("2A").id, child("1A").id]);
    await call("remove_node", { threadId: "3A", reason: "Not needed." });
    expect(states("4A")).toEqual(["draft"]);
    finish("1A");
    expect(states("4A")).toEqual(["active"]);
    await started("4A");
  });

  it("moves the nodes after it up, or removes the ones that have not started", async () => {
    fx.fake.script([HELD, HELD, HELD]);
    await call("propose_children", {
      children: [
        talk("one"),
        talk("two", { after: "one" }),
        talk("three", { after: "two" }),
        talk("four", { after: "three" }),
        talk("five", { after: "four" }),
        talk("runs", { after: "three" }),
      ],
    });
    await started("one");
    await call("remove_node", { threadId: "2A", reason: "Not needed.", after: "up" });
    expect(child("three")).toMatchObject({
      lifecycle: "draft",
      afterId: child("one").id,
      dependsOn: [child("one").id],
    });
    await call("update_node", { threadId: "runs", startEarly: true });
    await started("runs");
    expect(
      await call("remove_node", { threadId: "3A", reason: "Not needed.", after: "drop" }),
    ).toMatchObject({
      text: expect.stringMatching(
        /Also removed.*"four", .*"five"\.\nNot removed, because their work has started: .*"runs"/,
      ),
    });
    expect(states("four", "five", "runs")).toEqual(["dropped", "dropped", "active"]);
  });

  it("pauses any other node that waited for it until its lead changes the wait", async () => {
    fx.fake.script([HELD]);
    limit = 1;
    await call("propose_children", {
      children: [
        talk("one"),
        talk("colours"),
        talk("page", { independent: true, waitsFor: [{ node: "colours", need: "the file" }] }),
      ],
    });
    await started("one");
    expect(await call("remove_node", { threadId: "colours", reason: "Not needed." })).toMatchObject(
      {
        text: expect.stringContaining('"page" waited for 1B "colours" (the file)'),
      },
    );
    finish("one");
    expect(states("page")).toEqual(["draft"]);
    // Reopened, it is an ordinary wait again.
    fx.records.updateThread({ id: child("colours").id, patch: { lifecycle: "completed" } });
    expect(fx.records.batch(() => fx.nodes.scheduler.startReady(fx.headId))).toEqual([
      child("page").id,
    ]);
  });

  it("never starts a node removed before its session began", async () => {
    await fx.nodes.sessions.ensureSession(fx.headId);
    // No message leaves while this runs.
    await fx.nodes.outbox.between(fx.headId, async () => {
      await call("propose_children", { children: [talk("a")] });
      await call("remove_node", { threadId: "a", reason: "Not needed." });
      await say(true);
    });
    await toldHead('Removed 1A "a".');
    expect(messagesTo(fx, child("a").id)).toEqual([]);
    expect(fx.nodes.outbox.isPending(child("a").id)).toBe(false);
  });
});

describe("move_node", () => {
  /** a and z run; b, c and d wait in one line behind a, and c also waits for z. */
  const line = async () => {
    fx.fake.script([HELD, HELD]);
    await call("propose_children", {
      children: [
        talk("a", { lead: true }),
        talk("z"),
        talk("b", { after: "a" }),
        talk("c", { after: "b", waitsFor: [{ node: "z", need: "its part" }] }),
        talk("d", { after: "c" }),
      ],
    });
  };
  const all = ["a", "z", "b", "c", "d"];
  const labels = () => all.map((title) => child(title).label);
  const places = () =>
    all.map((title) => fx.records.getThread(child(title).afterId ?? "")?.title ?? null);
  const waits = (title: string) =>
    child(title).dependsOn.map((id) => fx.records.getThread(id)?.title);

  it("moves a node with the ones after it, and keeps its other waits and every ID", async () => {
    await line();
    const before = labels();
    const moved = await call("move_node", { threadId: "c", after: "z" });
    expect(moved.text).toBe(
      `${child("c").label} "c" now comes after ${child("z").label} "z". ` +
        `It no longer waits for ${child("b").label} "b".`,
    );
    expect(places()).toEqual([null, null, "a", "z", "c"]);
    expect(waits("c")).toEqual(["z"]);
    await call("move_node", { threadId: "c", after: "a" });
    expect(places()).toEqual([null, null, "a", "a", "c"]);
    expect(waits("c")).toEqual(["a"]);
    expect(labels()).toEqual(before);
  });

  it("moves a node alone, before another one, and closes the gap", async () => {
    await line();
    const before = labels();
    await call("move_node", { threadId: "c", before: "b", only: true });
    expect(places()).toEqual([null, null, "c", "a", "b"]);
    expect([waits("b"), waits("c"), waits("d")]).toEqual([["c"], ["a", "z"], ["b"]]);
    expect(labels()).toEqual(before);
  });

  it("refuses a place after a dropped node, which would let it start at once", async () => {
    await line();
    await call("remove_node", { threadId: "d", reason: "Not needed." });
    expect(await call("move_node", { threadId: "c", after: "d" })).toEqual({
      kind: "error",
      text: `${child("d").label} "d" is dropped, so nothing can move after it.`,
    });
    expect(waits("c")).toEqual(["b", "z"]);
    const added = await call("propose_children", { children: [talk("e", { after: "d" })] });
    expect(added.text).toBe(
      `"e": ${child("d").label} "d" is dropped, so nothing can come after it.`,
    );
  });

  it("starts nothing before work it was told to wait for, beside a node that started early", async () => {
    await line();
    const forA = [{ node: "a", need: "its file" }];
    await call("propose_children", {
      children: [
        talk("early", { after: "a", waitsFor: [{ node: "z", need: "its part" }] }),
        talk("moved", { independent: true, waitsFor: forA }),
      ],
    });
    await call("update_node", { threadId: "early", startEarly: true });
    await call("propose_children", {
      children: [talk("added", { before: "early", waitsFor: forA })],
    });
    expect(waits("added")).toEqual(["a"]);
    await call("move_node", { threadId: "added", after: "z", only: true });
    await call("update_node", { threadId: "early", startEarly: true });
    await call("move_node", { threadId: "moved", before: "early" });
    expect(waits("moved")).toEqual(["a"]);
    await call("update_node", { threadId: "b", startEarly: true, waitsFor: forA });
    expect(waits("b")).toEqual(["a"]);
    expect(states("added", "moved", "early", "b")).toEqual(["draft", "draft", "draft", "draft"]);
  });

  it("refuses a started node, a place behind its own followers, and another lead", async () => {
    await line();
    await call("propose_children", { children: [talk("in")] }, child("a").id);
    const refusal = async (input: JsonObject) => (await call("move_node", input)).text;
    expect(await refusal({ threadId: "a", after: "z" })).toContain("already started");
    expect(await refusal({ threadId: "b", after: "d" })).toContain("those nodes move along");
    expect(await refusal({ threadId: "b", after: "in" })).toContain(
      "Drop the node and add a new one below the other lead.",
    );
    expect(places()).toEqual([null, null, "a", "b", "c"]);
  });
});

describe("what a child comes after", () => {
  const after = (title: string) => fx.records.getThread(child(title).afterId ?? "")?.title;

  it("asks what each child of a later call continues, and adds nothing until it knows", async () => {
    fx.fake.script([HELD, HELD]);
    await call("propose_children", { children: [talk("a")] });
    const refused = await call("propose_children", { children: [talk("b")] });
    expect(refused).toEqual({
      kind: "error",
      text:
        'Say where "b" belongs: `after` with the node whose work it goes on from, `before` with ' +
        "the node it goes in front of, or `independent: true` when it is new work.",
    });
    expect(fx.records.listThreads({ treeId: fx.headId })).toHaveLength(2);

    await call("propose_children", { children: [talk("b", { independent: true })] });
    expect(after("b")).toBeUndefined();
    await started("b");
  });

  it("gives a follow-up the report of the done node it continues", async () => {
    fx.fake.script([HELD, HELD]);
    await call("propose_children", { children: [talk("a")] });
    fx.records.updateThread({ id: child("a").id, patch: { report: "Did a." } });
    finish("a");
    await call("propose_children", { children: [talk("b", { after: "a" })] });
    await vi.waitFor(() =>
      expect(messagesTo(fx, child("b").id)).toEqual([expect.stringContaining("Did a.")]),
    );
  });

  it("keeps a node's place when it no longer waits", async () => {
    fx.fake.script([HELD, HELD]);
    await call("propose_children", {
      children: [
        talk("a"),
        talk("c", { after: "a" }),
        talk("b", { after: "a", waitsFor: [{ node: "c", need: "its part" }] }),
      ],
    });
    await call("update_node", { threadId: "b", startEarly: true });
    const c = child("c").id;
    expect(child("b")).toMatchObject({
      dependsOn: [c],
      needs: { [c]: "its part" },
      startedEarly: true,
      lifecycle: "draft",
    });
    await call("update_node", { threadId: "b", waitsFor: [] });
    expect(child("b")).toMatchObject({ dependsOn: [], lifecycle: "active" });
    expect(after("b")).toBe("a");
  });
});

describe("doneWhen", () => {
  it("goes with the brief, and a started node hears when it changes", async () => {
    fx.fake.script([HELD, HELD]);
    const added = await call("propose_children", {
      children: [
        talk("a", { mode: "build", doneWhen: ["Tests pass", "Docs say so"] }),
        talk("b", { mode: "build", after: "a" }),
        talk("c", { after: "a" }),
      ],
    });
    // Only the build child without it, and it is still added.
    expect(added.text).toContain('Without `doneWhen`: "b".');
    expect(states("a", "b", "c")).toEqual(["active", "draft", "draft"]);
    const first =
      "Do a.\n\nThis must be true before you report `done`:\n\n- Tests pass\n- Docs say so";
    await vi.waitFor(() => expect(messagesTo(fx, child("a").id)).toEqual([first]));

    const changed = await call("update_node", { threadId: "a", doneWhen: ["Lint passes"] });
    expect(changed.text).toBe(
      'Updated 1A "a": doneWhen. It started, so its next message says what changed.',
    );
    expect(child("a").doneWhen).toEqual(["Lint passes"]);
  });
});

describe("update_node", () => {
  it("changes a waiting node and starts it when nothing holds it any more", async () => {
    fx.fake.script([HELD, HELD]);
    await call("propose_children", { children: [talk("a"), talk("b", { after: "a" })] });
    const result = await call("update_node", {
      threadId: "b",
      brief: "Do more.",
      startEarly: true,
    });
    expect(result.text).toBe('Updated 2A "b": startEarly, brief. It starts now.');
    await vi.waitFor(() => expect(messagesTo(fx, child("b").id)).toEqual(["Do more."]));
  });

  it("refuses a wait that leaves nodes stuck, also through a lead, and names them", async () => {
    fx.fake.script([HELD]);
    await call("propose_children", {
      children: [talk("a", { lead: true }), talk("b", { after: "a" })],
    });
    await call(
      "propose_children",
      { children: [talk("first"), talk("in", { after: "first" })] },
      child("a").id,
    );
    const before = child("in");
    const refused = await call("update_node", {
      threadId: "in",
      waitsFor: [{ node: "b", need: "its part" }],
    });
    expect(refused).toMatchObject({
      kind: "error",
      text: expect.stringContaining("would wait for each other for ever"),
    });
    for (const title of ["a", "b", "in"]) {
      expect(refused.text).toContain(`${child(title).label} "${title}"`);
    }
    expect(child("in")).toEqual(before);
    expect((await call("update_node", { threadId: "a", waitsFor: [] })).text).toBe(
      '1A "a" already started; a wait only holds up the start.',
    );
  });
});

function fail(): never {
  throw new Error("expected a session");
}
