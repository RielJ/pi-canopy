import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { ForksDocSchema } from "@pi-canopy/shared/threads/fork-group";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { SYNTHESIS_ENTRY_KIND } from "@pi-canopy/shared/threads/transcript-entries";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLifecycleService } from "../lifecycle/lifecycle-service";
import { apiOf, type Booted, entriesOfKind, headLedTesting } from "../lifecycle/head-led-testing";
import { appendUserMessage, conversationIdOf } from "../testing";
import { ForksDocs, ThreadDocs } from "../thread-docs";
import { createWriteSummaryTool } from "../write-summary";
import { createTreeEdits, type TreeEdits } from "./tree-edit";
import { REMOVE_STARTED_REASON, removeApproval } from "./tree-edit-tools";

const ctx = BACKGROUND_CONTEXT;
const testing = headLedTesting("tree-edit");

beforeEach(testing.setUp);
afterEach(testing.tearDown);

let launched = 0;

/** A launched node (a side quest, as Launch makes them) under `parentId`; returns its id. */
async function node(
  booted: Booted,
  parentId: string,
  title: string,
  doc: Partial<ThreadDoc> = {},
): Promise<string> {
  const { harness } = booted.server;
  launched += 1;
  // A parent needs an entry before anything branches from it.
  await appendUserMessage({
    harness,
    conversationId: await conversationIdOf(harness, parentId),
    text: `before ${title}`,
    timestamp: launched,
  });
  const created = await booted.threads.branches().addBranch({
    parentId,
    requestId: `launch-${launched}`,
    title,
    brief: `Build ${title}`,
    mode: doc.mode ?? "build",
  });
  if (created.kind !== "created") throw new Error(`addBranch ${title}: ${created.kind}`);
  if (Object.keys(doc).length > 0) await write(booted, created.threadId, doc);
  return created.threadId;
}

async function write(booted: Booted, id: string, doc: Partial<ThreadDoc>): Promise<void> {
  const thread = booted.threads.projection().thread(id);
  if (thread === undefined) throw new Error(`no thread ${id}`);
  await booted.server.harness.commit(async (tx) => {
    Object.assign(await tx.doc(ThreadDocs, id, thread.doc), doc);
  }, ctx);
}

function docOf(booted: Booted, id: string): ThreadDoc {
  const doc = booted.threads.projection().thread(id)?.doc;
  if (doc === undefined) throw new Error(`no thread ${id}`);
  return doc;
}

function editsOf(booted: Booted): TreeEdits {
  const { harness } = booted.server;
  const projection = booted.threads.projection();
  const lifecycle = createLifecycleService({
    harness,
    projection,
    context: ctx,
    writeSummaryTool: createWriteSummaryTool(() => {
      throw new Error("not in these tests");
    }),
  });
  return createTreeEdits({ projection, lifecycle: () => lifecycle, context: ctx });
}

function text(result: { ok: true; value: string } | { ok: false; message: string }): string {
  return result.ok ? result.value : `refused: ${result.message}`;
}

async function groupsOf(booted: Booted, id: string) {
  const thread = booted.threads.projection().thread(id);
  if (thread === undefined) throw new Error(`no thread ${id}`);
  const { harness } = booted.server;
  return harness.commit(
    async (tx) =>
      ForksDocSchema.parse(
        JSON.parse(JSON.stringify(await tx.doc(ForksDocs, thread.conversationId))),
      ).groups,
    ctx,
  );
}

describe("tree edits", () => {
  it("lists the editor's subtree, and only the HEAD and Discuss nodes may edit", async () => {
    const booted = await testing.boot();
    const { rootId, area, child } = await testing.feature(booted);
    const a = await node(booted, rootId, "A");
    const edits = editsOf(booted);

    const listed = text(edits.list(rootId));
    expect(listed.split("\n")).toEqual([
      expect.stringMatching(/^thread:\d+ "Root" \(head, .*\) \(you\)$/),
      expect.stringContaining(`  thread:${area} "Area" (discuss`),
      expect.stringContaining(`    thread:${child} "Child" (build`),
      expect.stringContaining(`  thread:${a} "A" (build`),
    ]);
    expect(text(edits.list(child))).toBe(
      "refused: Build nodes do not edit the tree; ask your parent.",
    );
    expect(text(edits.list(area))).not.toContain('"A"');
  });

  it("removes a node with its unsettled subtree, and keeps Done nodes Done", async () => {
    const booted = await testing.boot();
    const { rootId } = await testing.feature(booted);
    const area = await node(booted, rootId, "Sub", { mode: "discuss", planId: "plan-sub" });
    const below = await node(booted, area, "Below");
    const finished = await node(booted, area, "Finished", { lifecycle: "completed" });
    const keep = await node(booted, rootId, "Keep");
    const edits = editsOf(booted);
    expect(edits.removeStopsWork(rootId, area)).toBe(false);

    expect(text(await edits.remove({ editorId: rootId, ref: area, reason: "Out of scope" }))).toBe(
      'Removed "Sub" and 1 node(s) below it.',
    );
    expect(docOf(booted, area)).toMatchObject({ lifecycle: "dropped", dropReason: "Out of scope" });
    expect(docOf(booted, below)).toMatchObject({
      lifecycle: "dropped",
      dropReason: 'Removed with "Sub": Out of scope',
    });
    expect(docOf(booted, finished).lifecycle).toBe("completed");
    expect(docOf(booted, keep).lifecycle).toBe("draft");
    // The removed sub-head's own group is cancelled, so it gets no synthesis turn.
    expect((await groupsOf(booted, area)).map(({ state }) => state)).toEqual(["cancelled"]);
    expect(await entriesOfKind(booted.server.harness, area, SYNTHESIS_ENTRY_KIND)).toEqual([]);
    expect(text(await edits.remove({ editorId: rootId, ref: finished, reason: "x" }))).toContain(
      "Done nodes are not edited",
    );
  });

  // Tree-roles FR-SH4 (I29): removing every child settles the sub-head's group, and the server
  // rolls it up (K6) the same way as after a normal settle.
  it("rolls up a sub-head whose children are all removed", async () => {
    const booted = await testing.boot();
    const { rootId } = await testing.feature(booted);
    const area = await node(booted, rootId, "Sub", {
      mode: "discuss",
      planId: "plan-sub",
      lifecycle: "active",
    });
    const a = await node(booted, area, "A");
    const b = await node(booted, area, "B");
    const edits = editsOf(booted);

    await edits.remove({ editorId: area, ref: a, reason: "Not needed" });
    expect((await groupsOf(booted, area)).map(({ state }) => state)).toEqual(["open"]);
    expect(docOf(booted, area).lifecycle).toBe("active");
    await edits.remove({ editorId: area, ref: b, reason: "Not needed" });

    expect((await groupsOf(booted, area)).map(({ state }) => state)).toEqual(["settled"]);
    await expect.poll(() => docOf(booted, area).rolledUp).toBe("server");
    expect(docOf(booted, area)).toMatchObject({ lifecycle: "completed" });
    expect(docOf(booted, area).summary).toContain("all 2 nodes dropped, nothing landed");
  });

  it("parks removing a started node until the user answers", async () => {
    const booted = await testing.boot();
    const { rootId } = await testing.feature(booted);
    const area = await node(booted, rootId, "Sub", { mode: "discuss", planId: "plan-sub" });
    await node(booted, area, "Running", { lifecycle: "active" });
    const edits = editsOf(booted);
    const call = { id: "c1", name: "remove_node", arguments: { threadId: area, reason: "x" } };

    expect(edits.removeStopsWork(rootId, area)).toBe(true);
    expect(removeApproval(edits, call, rootId)).toEqual({
      callId: "c1",
      tool: "remove_node",
      reason: REMOVE_STARTED_REASON,
      detail: `${area}: x`,
    });
    const draftOnly = {
      ...call,
      arguments: { threadId: await node(booted, rootId, "D"), reason: "x" },
    };
    expect(removeApproval(edits, draftOnly, rootId)).toBeUndefined();
    expect(removeApproval(edits, { ...call, name: "move_node" }, rootId)).toBeUndefined();
  });

  it("moves a node into the new parent's fork group, and waits for a Build parent", async () => {
    const booted = await testing.boot();
    const { rootId } = await testing.feature(booted);
    const sub = await node(booted, rootId, "Sub", { mode: "discuss", planId: "plan-sub" });
    const base = await node(booted, rootId, "Base");
    const moved = await node(booted, rootId, "Moved");
    const edits = editsOf(booted);
    const api = apiOf(booted.server.harness);

    expect(text(await edits.move({ editorId: rootId, ref: moved, parentRef: base, api }))).toBe(
      'Moved "Moved" under "Base".',
    );
    const [baseGroup] = await groupsOf(booted, base);
    expect(docOf(booted, moved)).toMatchObject({
      parentId: base,
      forkGroupId: baseGroup?.id,
      dependsOn: [base],
    });
    expect(baseGroup?.branchIds).toEqual([moved]);
    expect((await groupsOf(booted, rootId)).flatMap(({ branchIds }) => branchIds)).not.toContain(
      moved,
    );

    await edits.move({ editorId: rootId, ref: moved, parentRef: sub, api });
    expect(docOf(booted, moved)).toMatchObject({ parentId: sub, dependsOn: [] });
    // Base's group lost its only branch: it is cancelled, not left open and empty.
    expect((await groupsOf(booted, base)).map(({ state }) => state)).toEqual(["cancelled"]);
  });

  it("refuses moves that loop or would make a node wait for its own descendant", async () => {
    const booted = await testing.boot();
    const { rootId } = await testing.feature(booted);
    const sub = await node(booted, rootId, "Sub", { mode: "discuss", planId: "plan-sub" });
    const inner = await node(booted, sub, "Inner");
    const waiter = await node(booted, rootId, "Waiter", { mode: "discuss", dependsOn: [inner] });
    const edits = editsOf(booted);
    const api = apiOf(booted.server.harness);

    expect(text(await edits.move({ editorId: rootId, ref: sub, parentRef: inner, api }))).toBe(
      'refused: "Sub" cannot move under itself.',
    );
    expect(text(await edits.move({ editorId: rootId, ref: sub, parentRef: waiter, api }))).toBe(
      `refused: "Waiter" waits for ${inner}, so it cannot sit above it.`,
    );
    expect(text(await edits.move({ editorId: sub, ref: inner, parentRef: rootId, api }))).toContain(
      "not a node below you",
    );
  });

  it("settles the old group when the moved node was its last open branch", async () => {
    const booted = await testing.boot();
    const { rootId } = await testing.feature(booted);
    const sub = await node(booted, rootId, "Sub", {
      mode: "discuss",
      planId: "plan-sub",
      lifecycle: "active",
    });
    await node(booted, sub, "Finished", { lifecycle: "completed", summary: "Did it" });
    const open = await node(booted, sub, "Open");
    const edits = editsOf(booted);

    await edits.move({
      editorId: rootId,
      ref: open,
      parentRef: rootId,
      api: apiOf(booted.server.harness),
    });
    expect((await groupsOf(booted, sub)).map(({ state }) => state)).toEqual(["settled"]);
    expect(await entriesOfKind(booted.server.harness, sub, SYNTHESIS_ENTRY_KIND)).toHaveLength(1);
  });

  it("updates a draft's title, brief and dependencies, and sends a started node its new brief", async () => {
    const booted = await testing.boot();
    const { rootId } = await testing.feature(booted);
    const first = await node(booted, rootId, "First");
    const draft = await node(booted, rootId, "Draft");
    const started = await node(booted, rootId, "Started", { lifecycle: "active" });
    const edits = editsOf(booted);
    const api = apiOf(booted.server.harness);

    const changed = await edits.update({
      editorId: rootId,
      args: {
        threadId: draft,
        title: "Renamed",
        brief: "New brief",
        dependsOn: [`thread:${first}`],
      },
      callId: "c1",
      api,
    });
    expect(text(changed)).toBe('Updated "Renamed": title, dependsOn, brief.');
    expect(docOf(booted, draft)).toMatchObject({
      title: "Renamed",
      brief: "New brief",
      dependsOn: [first],
    });

    const cycle = await edits.update({
      editorId: rootId,
      args: { threadId: first, dependsOn: [draft] },
      callId: "c2",
      api,
    });
    expect(text(cycle)).toContain("cycle");
    const late = await edits.update({
      editorId: rootId,
      args: { threadId: started, dependsOn: [] },
      callId: "c3",
      api,
    });
    expect(text(late)).toContain("already started");

    await edits.update({
      editorId: rootId,
      args: { threadId: started, brief: "Do Y" },
      callId: "c4",
      api,
    });
    expect(docOf(booted, started).brief).toBe("Do Y");
    const conversation = await booted.server.harness.conversation(
      await conversationIdOf(booted.server.harness, started),
      ctx,
    );
    const page = await conversation?.entries({ order: "descending" }, 5, undefined, ctx);
    expect(JSON.stringify(page?.items)).toContain('[Brief updated by \\"Root\\"]');
    // Node context rec #1: a pointer and the changed lines; the brief itself is in canopy_context.
    expect(JSON.stringify(page?.items)).toContain("canopy_context");
    expect(JSON.stringify(page?.items)).toContain("+ Do Y");
  });

  it("widens a started node's owns, tells it, and names the node the path is shared with", async () => {
    const booted = await testing.boot();
    const { rootId, area } = await testing.feature(booted);
    const fixer = await node(booted, rootId, "Fixer", { lifecycle: "active" });
    const owner = await node(booted, rootId, "Owner", {
      lifecycle: "active",
      ownsGranted: ["src/specs"],
    });
    const edits = editsOf(booted);
    const api = apiOf(booted.server.harness);

    const grant = await edits.update({
      editorId: rootId,
      args: { threadId: fixer, owns: ["./src/specs/home.spec.ts", "src/app/"] },
      callId: "g1",
      api,
    });
    expect(text(grant)).toBe(
      'Updated "Fixer": owns (+src/specs/home.spec.ts, src/app; its next message says so). ' +
        `Shared, not moved: src/specs with thread:${owner} "Owner". A write by either warns the other.`,
    );
    expect(docOf(booted, fixer).ownsGranted).toEqual(["src/specs/home.spec.ts", "src/app"]);
    // Shared, not transferred: the other owner keeps its path.
    expect(docOf(booted, owner).ownsGranted).toEqual(["src/specs"]);
    const conversation = await booted.server.harness.conversation(
      await conversationIdOf(booted.server.harness, fixer),
      ctx,
    );
    const page = await conversation?.entries({ order: "descending" }, 5, undefined, ctx);
    expect(JSON.stringify(page?.items)).toContain(
      "You now also own: src/specs/home.spec.ts, src/app",
    );

    // A path it already owns, through a folder, is not added twice.
    const again = await edits.update({
      editorId: rootId,
      args: { threadId: fixer, owns: ["src/app/main.ts"] },
      callId: "g2",
      api,
    });
    expect(text(again)).toBe('Updated "Fixer": owns (it already owned every path).');
    expect(docOf(booted, fixer).ownsGranted).toEqual(["src/specs/home.spec.ts", "src/app"]);

    const discuss = await edits.update({
      editorId: rootId,
      args: { threadId: area, owns: ["src"] },
      callId: "g3",
      api,
    });
    expect(text(discuss)).toBe('refused: "Area" is not a Build node; only Build nodes own paths.');
  });

  it("refuses remove, move and update in a closed tree, naming the feature; list still reads", async () => {
    const booted = await testing.boot();
    const { rootId, area } = await testing.feature(booted);
    const draft = await node(booted, rootId, "Draft");
    const started = await node(booted, rootId, "Started", { lifecycle: "active" });
    await write(booted, rootId, {
      closed: {
        outcome: "abandoned",
        reason: null,
        at: 1,
        requestId: "close-1",
        prior: { rootArchived: false, driver: null, tasks: [], autoStart: [] },
      },
    });
    const edits = editsOf(booted);
    const api = apiOf(booted.server.harness);
    const refusal = 'refused: The feature "Root" is closed. Reopen it first.';

    expect(edits.removeStopsWork(rootId, started)).toBe(false);
    expect(text(await edits.remove({ editorId: rootId, ref: draft, reason: "x" }))).toBe(refusal);
    expect(text(await edits.move({ editorId: rootId, ref: draft, parentRef: area, api }))).toBe(
      refusal,
    );
    expect(text(await edits.move({ editorId: area, ref: "x", parentRef: area, api }))).toBe(
      refusal,
    );
    expect(
      text(
        await edits.update({
          editorId: rootId,
          args: { threadId: started, title: "Renamed", brief: "Do Z" },
          callId: "c1",
          api,
        }),
      ),
    ).toBe(refusal);
    expect(docOf(booted, draft)).toMatchObject({ lifecycle: "draft", parentId: rootId });
    expect(docOf(booted, started)).toMatchObject({ title: "Started", brief: "Build Started" });
    expect(text(edits.list(rootId))).toContain('"Draft"');
  });
});
