/** A node that waits for one thing starts when it is handed over, while the other one works on. */
import { existsSync, readFileSync } from "node:fs";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { JsonObject } from "@pi-canopy/shared/json";
import { RequestIdSchema } from "@pi-canopy/shared/route";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ScriptedTurn } from "@/features/harness/port/contract-fixture";
import { continuedBy, type ThreadRecord } from "../../records/thread-records";
import {
  callTool,
  createNodeFixture,
  messagesTo,
  type NodeFixture,
} from "../../sessions/__tests__/node-testing";
import { createCompleteNode } from "../../finish/complete-node";
import { treeEdges } from "../../read-model/views";

/** A turn that runs until the test releases or aborts it. */
const HELD: ScriptedTurn = { steps: [{ kind: "hold" }], usage: null };

let fx: NodeFixture;
let calls = 0;
beforeEach(async () => {
  fx = await createNodeFixture();
  calls = 0;
  // The first turn of `colours`.
  fx.fake.script([HELD]);
});
afterEach(() => fx.close());

const call = (name: string, input: JsonObject, threadId = fx.headId) =>
  callTool(fx, { threadId, name, input, callId: `c${(calls += 1)}` });

function child(title: string): ThreadRecord {
  const found = fx.records
    .listThreads({ treeId: fx.headId, archived: true })
    .find((thread) => thread.title === title);
  if (found === undefined) throw new Error(`no child ${title}`);
  return found;
}

const heard = (title: string) => messagesTo(fx, child(title).id).join("\n---\n");

const gets = (title: string, text: string) =>
  vi.waitFor(() => expect(heard(title)).toContain(text), { timeout: 4000 });

const endTurn = (title: string) => {
  const { sessionId } = child(title);
  if (sessionId === null) throw new Error(`${title} has no session`);
  fx.fake.release({ sessionId });
};

const colours: JsonObject = { title: "colours", brief: "Pick them.", mode: "discuss" };
const page: JsonObject = {
  title: "page",
  brief: "Use them.",
  mode: "discuss",
  independent: true,
  waitsFor: [{ node: "colours", need: "the red", until: "handed_over" }],
};

/** The folder the node works in. */
const folderOf = (title: string): string => {
  const node = child(title);
  const tree = fx.records.getTree(node.treeId);
  if (tree === undefined) throw new Error("no tree");
  return fx.nodes.folders.recordedFolderOf(node, tree.repo);
};

/** What the graph says about the wait of `page`. */
const edge = () =>
  treeEdges(fx.records.listThreads({ treeId: fx.headId, archived: true })).find(
    ({ kind, target }) => kind === "dependency" && target === child("page").id,
  );

const both = async () => {
  await call("propose_children", { children: [colours, page] });
  await gets("colours", "Pick them.");
};

describe("hand_over", () => {
  it("starts the waiting node while the other one works on, and sends it newer versions", async () => {
    await both();
    expect(heard("colours")).toContain("the red");
    expect(child("page").lifecycle).toBe("draft");
    expect(edge()).toMatchObject({ need: "the red", handOver: "open" });

    const done = { result: "done", text: "Picked." };
    expect(await call("report", done, child("colours").id)).toMatchObject({
      kind: "error",
      text: expect.stringContaining('"page": the red'),
    });

    await call("hand_over", { to: "page", text: "It is #c00." }, child("colours").id);
    await gets("page", "It is #c00.");
    expect(edge()).toMatchObject({ handOver: "over" });
    expect(heard("page")).toMatch(/^Use them\./);
    expect(child("colours").lifecycle).toBe("active");
    // Its branch starts without the other one's unfinished work.
    expect(continuedBy(child("page"))).toEqual([]);

    await call("hand_over", { to: "page", text: "Now it is #d00." }, child("colours").id);
    await gets("page", "Now it is #d00.");
    expect(await call("report", done, child("colours").id)).toMatchObject({ kind: "ok" });
  });

  it("tells a running node what it owes since a later call, and wants a new report", async () => {
    await call("propose_children", { children: [colours] });
    await gets("colours", "Pick them.");
    await call("report", { result: "done", text: "Picked." }, child("colours").id);
    await call("propose_children", { children: [page] });
    expect(child("colours")).toMatchObject({ lifecycle: "active", reportedAt: null });
    expect(child("page").handOvers).toEqual({ [child("colours").id]: "told" });
    expect(fx.nodes.outbox.isPending(child("colours").id)).toBe(true);
  });

  it("refuses to wait for one node in two ways, which would lose the longer wait", async () => {
    const twice = [
      { node: "colours", need: "the code", until: "done" },
      { node: "colours", need: "the red", until: "handed_over" },
    ];
    const refused = { kind: "error", text: expect.stringMatching(/names .*"colours" twice/) };
    expect(
      await call("propose_children", { children: [colours, { ...page, waitsFor: twice }] }),
    ).toMatchObject(refused);
    await both();
    expect(await call("update_node", { threadId: "page", waitsFor: twice })).toMatchObject(refused);
    expect(child("page").needs).toEqual({ [child("colours").id]: "the red" });
  });

  it("pauses the waiting node when the other one cannot, until its lead changes the wait", async () => {
    await both();
    await call("hand_over", { to: "page", cannot: "Nobody chose." }, child("colours").id);
    await vi.waitFor(() =>
      expect(messagesTo(fx, fx.headId).join("\n")).toMatch(/Nobody chose\.[^]*"page"/),
    );
    expect(child("page").lifecycle).toBe("draft");
    expect(edge()).toMatchObject({ handOver: "lost" });
    expect((await call("list_nodes", {})).text).toContain("cannot hand it over");

    await call("update_node", { threadId: "page", waitsFor: [] });
    await gets("page", "Use them.");
  });

  it("sends copies of files that never change", async () => {
    await both();
    const send = async (text: string) => {
      await writeFile(join(folderOf("colours"), "red.svg"), text);
      const input = { to: "page", text: `As ${text}.`, files: ["red.svg"] };
      expect(await call("hand_over", input, child("colours").id)).toMatchObject({ kind: "ok" });
      await gets("page", `As ${text}.`);
      const paths = [...heard("page").matchAll(/`(\/[^`]+red\.svg)`/g)].map(([, path]) => path);
      return paths.at(-1) ?? "no copy";
    };
    const first = await send("one");
    const second = await send("two");
    expect([first, second].map((path) => readFileSync(path, "utf8"))).toEqual(["one", "two"]);
  });

  it("copies no file that the node may not read, and then sends nothing", async () => {
    await both();
    const folder = folderOf("colours");
    const secret = join(fx.dataDir, "note.txt");
    await Promise.all([
      writeFile(join(folder, ".env"), "KEY=1\n"),
      writeFile(join(folder, "fine.txt"), "x\n"),
      writeFile(secret, "x\n"),
      symlink(secret, join(folder, "link.txt")),
      mkdir(join(folder, "folder")),
    ]);
    for (const [file, why] of [
      ["link.txt", "is protected, or outside"],
      [secret, "is protected, or outside"],
      [".env", "is a secret file"],
      [".git", "one of git's own files"],
      ["folder", "is not a file"],
      ["none.txt", "There is no file none.txt"],
    ] as const) {
      const input = { to: "page", text: "Here.", files: ["fine.txt", file] };
      expect(await call("hand_over", input, child("colours").id)).toMatchObject({
        kind: "error",
        text: expect.stringContaining(why),
      });
    }
    expect(child("page").lifecycle).toBe("draft");
    expect(existsSync(join(fx.repo.path, ".pi/canopy/shared"))).toBe(false);
  });

  it("pauses the waiting node when the user marks the other one done", async () => {
    await both();
    endTurn("colours");
    const complete = createCompleteNode({
      ...fx.nodes,
      records: fx.records,
      worktrees: fx.worktrees,
      log: fx.log,
      summaryOf: async () => ({ ok: true, value: undefined }),
    });
    await vi.waitFor(() =>
      complete(child("colours").id, {
        requestId: RequestIdSchema.parse("done"),
        summary: "Good enough.",
      }),
    );
    await vi.waitFor(() =>
      expect(messagesTo(fx, fx.headId).join("\n")).toMatch(/did not hand over[^]*"page"/),
    );
    expect(child("page").lifecycle).toBe("draft");
  });
});
