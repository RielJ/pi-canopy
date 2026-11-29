import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { type ConversationId, createRegistry, type Harness } from "@earendil-works/pi-durable";
import { PatchThreadRequestSchema } from "@pi-canopy/shared/api/endpoints";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import type { ThreadDoc } from "@pi-canopy/shared/threads/thread-doc";
import { MODE_CHANGE_ENTRY_KIND } from "@pi-canopy/shared/threads/transcript-entries";
import { pino } from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openSqliteHarness } from "@/lib/durable/open-harness";
import { createScriptedProvider } from "@/lib/durable/testing/scripted-provider";
import { runSettingsDefaults } from "../run-settings";
import { ThreadDocs } from "../thread-docs";
import { createThreadProjection, type ThreadProjection } from "../views/projection";
import { chatListItem } from "../views/views";
import { createThreadUpdates, type ThreadUpdates } from "./thread-update";

const ctx = BACKGROUND_CONTEXT;
let dir: string;
let harness: Harness;
let projection: ThreadProjection;
let updates: ThreadUpdates;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "pi-canopy-thread-update-"));
  const provider = createScriptedProvider();
  const opened = await openSqliteHarness({
    path: join(dir, "harness.sqlite"),
    options: { models: provider.models, registry: createRegistry() },
    context: ctx,
  });
  harness = opened.harness;
  const built = createThreadProjection({ harness, log: pino({ level: "silent" }), context: ctx });
  projection = built;
  const defaults = runSettingsDefaults({ base: defaultRunSettingsView, defaultModels: undefined });
  updates = createThreadUpdates({
    harness,
    projection: built,
    models: provider.models,
    row: (thread) => chatListItem(built, thread, defaults),
    context: ctx,
  });
});

afterEach(async () => {
  projection.stop();
  await harness.close(ctx);
  await rm(dir, { recursive: true, force: true });
});

/** A thread row in a fresh conversation; `rootId` and `parentId` default to a root of its own. */
async function thread(
  fields: Partial<ThreadDoc> = {},
): Promise<{ id: string; conversationId: ConversationId }> {
  const conversation = await harness.createConversation(
    {
      ownership: { kind: "ownerless" },
      init: async (tx, conversationId) => {
        const id = String(conversationId);
        await tx.doc(ThreadDocs, id, {
          kind: "head",
          title: `Thread ${id}`,
          rootId: id,
          parentId: null,
          forkGroupId: null,
          anchorEntryId: null,
          brief: null,
          mode: "discuss",
          lifecycle: "active",
          archived: false,
          dependsOn: [],
          summary: null,
          dropReason: null,
          createdAt: 1,
          ...fields,
        });
      },
    },
    ctx,
  );
  const id = String(conversation.id);
  // The projection tracks a new conversation after the commit that created it.
  await vi.waitFor(() => expect(projection.thread(id)).toBeDefined());
  return { id, conversationId: conversation.id };
}

/** A `PATCH` body as the route receives it after its schema. */
function patch(fields: Record<string, unknown>) {
  return PatchThreadRequestSchema.parse({ requestId: "req-1", ...fields });
}

/** A root and two sibling branches under it. */
async function rootWithSiblings() {
  const root = await thread();
  const branch = { kind: "fork", rootId: root.id, parentId: root.id } as const;
  const a = await thread(branch);
  const b = await thread(branch);
  return { root, a, b };
}

function doc(id: string): ThreadDoc {
  const projected = projection.thread(id);
  if (projected === undefined) throw new Error(`no thread ${id}`);
  return projected.doc;
}

describe("thread updates: PATCH rules", () => {
  it("refuses a dependency that closes a cycle and keeps the row", async () => {
    const { a, b } = await rootWithSiblings();
    expect(
      await updates.update({ threadId: a.id, patch: patch({ dependsOn: [b.id] }) }),
    ).toMatchObject({ kind: "updated" });
    const refused = await updates.update({ threadId: b.id, patch: patch({ dependsOn: [a.id] }) });
    expect(refused).toMatchObject({ kind: "cycle" });
    expect(doc(b.id).dependsOn).toEqual([]);
  });

  it("refuses a dependency on an unknown thread as invalid_dependencies", async () => {
    const { a } = await rootWithSiblings();
    const refused = await updates.update({
      threadId: a.id,
      patch: patch({ dependsOn: ["999999"] }),
    });
    expect(refused).toMatchObject({ kind: "invalid_dependencies" });
  });

  it("lets one of two concurrent links commit and refuses the one that would close a cycle", async () => {
    const { a, b } = await rootWithSiblings();
    const results = await Promise.all([
      updates.update({ threadId: a.id, patch: patch({ dependsOn: [b.id] }) }),
      updates.update({ threadId: b.id, patch: patch({ dependsOn: [a.id] }) }),
    ]);
    expect(results.map((r) => r.kind)).toEqual(["updated", "cycle"]);
    expect(doc(a.id).dependsOn).toEqual([b.id]);
    expect(doc(b.id).dependsOn).toEqual([]);
  });

  it("writes one mode-change entry per change, none for the same mode", async () => {
    const root = await thread();
    await updates.update({ threadId: root.id, patch: patch({ mode: "build" }) });
    await updates.update({ threadId: root.id, patch: patch({ mode: "build" }) });
    expect(doc(root.id).mode).toBe("build");
    const conversation = await harness.conversation(root.conversationId, ctx);
    if (conversation === undefined) throw new Error("no conversation");
    const page = await conversation.entries({ order: "ascending" }, 100, undefined, ctx);
    const changes = page.items.filter((e) => e.kind === MODE_CHANGE_ENTRY_KIND).map((e) => e.data);
    expect(changes).toEqual([{ from: "discuss", to: "build" }]);
  });

  // Tree-roles FR-SH3 (I16): the plan's size was for the old role.
  it("drops the plan's model size when a mode change changes the role", async () => {
    const head = await thread({ lead: "head" });
    const node = await thread({
      kind: "fork",
      rootId: head.id,
      parentId: head.id,
      mode: "build",
      planId: "p1",
      modelTier: "small",
    });
    await updates.update({ threadId: node.id, patch: patch({ mode: "discuss" }) });
    expect(doc(node.id)).toMatchObject({ mode: "discuss" });
    expect(doc(node.id).modelTier).toBeUndefined();
  });

  it("clears auto-start when it archives a thread", async () => {
    const root = await thread({ autoStart: true });
    const result = await updates.update({
      threadId: root.id,
      patch: patch({ archived: true }),
    });
    expect(result).toMatchObject({ kind: "updated", thread: { id: root.id } });
    expect(doc(root.id)).toMatchObject({ archived: true });
    expect(doc(root.id).autoStart).toBeUndefined();
  });

  it("refuses an unknown model and writes nothing", async () => {
    const root = await thread();
    const result = await updates.update({
      threadId: root.id,
      patch: patch({ title: "Renamed", settings: { model: { provider: "faux", id: "nope" } } }),
    });
    expect(result).toEqual({
      kind: "invalid_model",
      message: "settings.model: no model faux/nope",
    });
    expect(doc(root.id).title).toBe(`Thread ${root.id}`);
  });

  it("accepts a known model", async () => {
    const root = await thread();
    const result = await updates.update({
      threadId: root.id,
      patch: patch({ settings: { model: { provider: "faux", id: "faux-1" } } }),
    });
    expect(result).toMatchObject({ kind: "updated" });
    expect(doc(root.id).settings?.model).toEqual({ provider: "faux", id: "faux-1" });
  });

  it("answers not_found for a deleted thread and an unknown one", async () => {
    const root = await thread({ deletedAt: 5 });
    const rename = patch({ title: "Renamed" });
    expect(await updates.update({ threadId: root.id, patch: rename })).toEqual({
      kind: "not_found",
      message: "No such thread",
    });
    expect(await updates.update({ threadId: "424242", patch: rename })).toMatchObject({
      kind: "not_found",
    });
  });
});

describe("thread updates: tags", () => {
  it("accepts a suggestion and refuses one that is not suggested", async () => {
    const root = await thread({ suggestedTags: ["auth"] });
    expect(await updates.tag({ threadId: root.id, tag: "auth", action: "accept" })).toMatchObject({
      kind: "updated",
    });
    expect(doc(root.id)).toMatchObject({ tags: ["auth"], suggestedTags: [] });
    expect(await updates.tag({ threadId: root.id, tag: "ui", action: "dismiss" })).toEqual({
      kind: "conflict",
      message: '"ui" is not a suggested tag',
    });
  });
});
