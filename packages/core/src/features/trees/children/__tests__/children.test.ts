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
                talk("After", { dependsOn: [1] }),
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
      children: [talk("a"), talk("b", { dependsOn: [0] }), talk("c", { dependsOn: [1] })],
    });
    expect(states("a", "b", "c")).toEqual(["active", "draft", "draft"]);
    finish("a");
    expect(states("b", "c")).toEqual(["active", "draft"]);
    await started("b");
  });

  it.each(["a", "#2"])("waits for a child of an earlier call, named as %s", async (ref) => {
    fx.fake.script([HELD]);
    await call("propose_children", { children: [talk("a")] });
    const result = await call("propose_children", {
      children: [talk("b", { dependsOnTitles: [ref] })],
    });
    expect(result.text).toContain('- #3 "b": waits on #2 "a"');
  });

  it.each([
    [
      "a cycle",
      [talk("a", { dependsOn: [1] }), talk("b", { dependsOn: [0] }), talk("c")],
      "These children wait on each other: a, b.",
    ],
    ["itself", [talk("a", { dependsOn: [0] })], '"a" cannot wait on itself.'],
    ["no such index", [talk("a", { dependsOn: [4] })], '"a": this call has no child at index 4.'],
    [
      "an unknown title",
      [talk("a", { dependsOnTitles: ["z"] })],
      '"a": none of your earlier children is "z".',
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
  it("shows the nodes below the caller with their states", async () => {
    fx.fake.script([HELD]);
    await call("propose_children", { children: [talk("a"), talk("b", { dependsOn: [0] })] });
    expect((await call("list_nodes", {})).text).toBe(
      '- #2 "a" [started]\n- #3 "b" [waiting, waits on #2]',
    );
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
    await call("propose_children", { children: [talk("a"), talk("b", { dependsOn: [0] })] });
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
    await toldHead('The user agreed. Removed "a".\nStopped: #2 "a".\nStarted: #3 "b".');
    expect(await fx.fake.activity({ sessionId })).toEqual({ ok: true, value: { kind: "idle" } });
    await started("b");
    expect(await call("remove_node", { threadId: "a", reason: "Again." })).toEqual({
      kind: "error",
      text: '"a" is already dropped; it cannot change.',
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
    await toldHead('The user said no: "a" is not removed.');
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
    await toldHead('nothing changed. "a" is already done; it cannot change.');
    expect(states("a")).toEqual(["completed"]);
  });

  it("removes a node that waits without a question, and never starts it", async () => {
    fx.fake.script([HELD]);
    await call("propose_children", { children: [talk("a"), talk("b", { dependsOn: [0] })] });
    await started("a");
    expect(await call("remove_node", { threadId: "b", reason: "Not needed." })).toEqual({
      kind: "ok",
      text: 'Removed "b".',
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
        talk("2A", { dependsOn: [0] }),
        talk("3A", { dependsOn: [1] }),
        talk("4A", { dependsOn: [2] }),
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

  it("never starts a node removed before its session began", async () => {
    await fx.nodes.sessions.ensureSession(fx.headId);
    // No message leaves while this runs.
    await fx.nodes.outbox.between(fx.headId, async () => {
      await call("propose_children", { children: [talk("a")] });
      await call("remove_node", { threadId: "a", reason: "Not needed." });
      await say(true);
    });
    await toldHead('Removed "a".');
    expect(messagesTo(fx, child("a").id)).toEqual([]);
    expect(fx.nodes.outbox.isPending(child("a").id)).toBe(false);
  });
});

describe("move_node", () => {
  it("moves a started node and tells it, but not one with sibling dependencies", async () => {
    fx.fake.script([HELD, HELD]);
    await call("propose_children", {
      children: [talk("a", { lead: true }), talk("b"), talk("c", { dependsOn: [0] })],
    });
    await started("b");
    await call("move_node", { threadId: "b", parentId: "a" });
    expect(child("b").parentId).toBe(child("a").id);
    fx.fake.release({ sessionId: child("b").sessionId ?? fail() });
    await vi.waitFor(() =>
      expect(messagesTo(fx, child("b").id)[1]).toContain('You now report to "a".'),
    );
    const stuck = await call("move_node", { threadId: "c", parentId: "b" });
    expect(stuck.text).toContain('"c" has sibling dependencies: it waits on #2 "a"');
    const inside = await call("move_node", { threadId: "a", parentId: "b" });
    expect(inside.text).toBe('"a" cannot move under itself or a node below it.');
  });
});

describe("what a child builds on", () => {
  const buildsOn = (title: string) =>
    child(title).buildsOn.map((id) => fx.records.getThread(id)?.title);

  it("asks what each child of a later call continues, and adds nothing until it knows", async () => {
    fx.fake.script([HELD, HELD]);
    await call("propose_children", { children: [talk("a")] });
    const refused = await call("propose_children", { children: [talk("b")] });
    expect(refused).toEqual({
      kind: "error",
      text:
        'You already have children, so say where "b" belongs: `buildsOn` with the earlier ' +
        "children it continues, or [] when it is new work.",
    });
    expect(fx.records.listThreads({ treeId: fx.headId })).toHaveLength(2);

    await call("propose_children", { children: [talk("b", { buildsOn: [] })] });
    expect(buildsOn("b")).toEqual([]);
    await started("b");
  });

  it("starts a follow-up of a node that still runs at once", async () => {
    fx.fake.script([HELD, HELD]);
    await call("propose_children", { children: [talk("a")] });
    const result = await call("propose_children", { children: [talk("b", { buildsOn: ["#2"] })] });
    expect(result.text).toContain('- #3 "b": started');
    expect(child("b").dependsOn).toEqual([]);
    expect(buildsOn("b")).toEqual(["a"]);
    expect((await call("list_nodes", {})).text).toContain("builds on #2");
  });

  it("gives a follow-up the report of the done node it continues", async () => {
    fx.fake.script([HELD, HELD]);
    await call("propose_children", { children: [talk("a")] });
    fx.records.updateThread({ id: child("a").id, patch: { report: "Did a." } });
    finish("a");
    await call("propose_children", { children: [talk("b", { buildsOn: ["a"] })] });
    await vi.waitFor(() =>
      expect(messagesTo(fx, child("b").id)).toEqual([expect.stringContaining("Did a.")]),
    );
  });

  it("keeps a node's place when it no longer waits, until buildsOn says otherwise", async () => {
    fx.fake.script([HELD, HELD]);
    await call("propose_children", { children: [talk("a"), talk("b", { dependsOn: [0] })] });
    await call("update_node", { threadId: "b", dependsOn: [] });
    expect(child("b").dependsOn).toEqual([]);
    expect(buildsOn("b")).toEqual(["a"]);
    // It started, and its place can still change.
    const result = await call("update_node", { threadId: "b", buildsOn: [] });
    expect(result.text).toBe('Updated "b": buildsOn.');
    expect(buildsOn("b")).toEqual([]);
  });
});

describe("doneWhen", () => {
  it("goes with the brief, and a started node hears when it changes", async () => {
    fx.fake.script([HELD, HELD]);
    const added = await call("propose_children", {
      children: [
        talk("a", { mode: "build", doneWhen: ["Tests pass", "Docs say so"] }),
        talk("b", { mode: "build", dependsOn: [0] }),
        talk("c", { dependsOn: [0] }),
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
      'Updated "a": doneWhen. It started, so its next message says what changed.',
    );
    expect(child("a").doneWhen).toEqual(["Lint passes"]);
  });
});

describe("update_node", () => {
  it("changes a waiting node and starts it when nothing holds it any more", async () => {
    fx.fake.script([HELD, HELD]);
    await call("propose_children", { children: [talk("a"), talk("b", { dependsOn: [0] })] });
    const result = await call("update_node", { threadId: "b", brief: "Do more.", dependsOn: [] });
    expect(result.text).toBe('Updated "b": dependsOn, brief. It starts now.');
    await vi.waitFor(() => expect(messagesTo(fx, child("b").id)).toEqual(["Do more."]));
  });

  it("refuses a dependency that closes a cycle, and dependsOn on a started node", async () => {
    fx.fake.script([HELD]);
    await call("propose_children", {
      children: [talk("a"), talk("b", { dependsOn: [0] }), talk("c", { dependsOn: [1] })],
    });
    expect((await call("update_node", { threadId: "b", dependsOn: ["c"] })).text).toBe(
      '"c" already waits on "b".',
    );
    expect((await call("update_node", { threadId: "a", dependsOn: [] })).text).toBe(
      '"a" already started; dependsOn only gates the start.',
    );
  });
});

function fail(): never {
  throw new Error("expected a session");
}
