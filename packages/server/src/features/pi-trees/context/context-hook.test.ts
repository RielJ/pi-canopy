import { describe, expect, it, vi } from "vitest";
import { memoryTreeStore } from "@/features/engine/ports/testing/memory-ports";
import type { TreeStore } from "@/features/engine/ports/tree-store";
import { AskDocs, treeDoc } from "@/features/journal/node-messages/node-message-docs";
import { childKey, type PiChild, PiChildDocs } from "../children/children";
import { newPiNodeId, type PiNodeId } from "../ids";
import { answerContextHook } from "./context-hook";

const row = { id: newPiNodeId(), cwd: "/repo" };
const h = row.id;

function headStore() {
  const store = memoryTreeStore();
  store.addNode({
    id: h,
    treeId: h,
    parentId: undefined,
    projectId: "p",
    title: "H",
    role: "feature_head",
  });
  return store;
}

async function addChild(
  store: ReturnType<typeof memoryTreeStore>,
  title: string,
  doc: Partial<PiChild> = {},
): Promise<PiNodeId> {
  const id = newPiNodeId();
  store.addNode({ id, treeId: h, parentId: h, projectId: "p", title, role: "feature_build" });
  const value: PiChild = {
    parentId: h,
    title,
    brief: `do ${title}`,
    dependsOn: [],
    state: "started",
    order: 0,
    ...doc,
  };
  await store.transact((tx) => tx.put(PiChildDocs, childKey(h, id), value));
  return id;
}

const onError = vi.fn<(error: unknown) => void>();

describe("answerContextHook", () => {
  it("answers before_agent_start with the prompt text and session_compact with the asks", async () => {
    const store = headStore();
    await store.transact((tx) =>
      tx.put(AskDocs, treeDoc(h, "k"), { askId: "k", from: h, to: h, question: "q", at: 1 }),
    );
    const start = await answerContextHook({
      store,
      row,
      request: { hook: "before_agent_start" },
      onError,
    });
    expect(start.systemPromptAppend).toMatch(/^\n\n\[canopy\] You are node "H" \(pt_/);
    expect(start.watchWrites).toBeUndefined();
    const compact = await answerContextHook({
      store,
      row,
      request: { hook: "session_compact" },
      onError,
    });
    expect(compact.summaryAppend).toMatch(/^\n\n\[Coordination\]/);
    expect(onError).not.toHaveBeenCalled();
  });

  it("gives no text when the store read fails, and reports the error", async () => {
    const failure = new Error("db gone");
    const store: TreeStore = {
      node: () => Promise.reject(failure),
      members: () => Promise.resolve([]),
      heads: () => Promise.resolve([]),
      read: () => Promise.resolve(undefined),
      list: () => Promise.resolve([]),
      transact: () => Promise.reject(failure),
    };
    const failed = vi.fn<(error: unknown) => void>();
    const reply = await answerContextHook({
      store,
      row,
      request: { hook: "before_agent_start" },
      onError: failed,
    });
    expect(reply).toStrictEqual({ messages: [] });
    expect(failed).toHaveBeenCalledWith(failure);
  });
});

describe("owns on pi build nodes (slice 35b)", () => {
  it("warns a write into a sibling's owns and tells the owner at its next run", async () => {
    const store = headStore();
    const a = await addChild(store, "Auth", { owns: ["src/auth"] });
    const b = await addChild(store, "Billing", { owns: ["src/billing"], order: 1 });
    const rowA = { id: a, cwd: "/wt/a" };

    const start = await answerContextHook({
      store,
      row: rowA,
      request: { hook: "before_agent_start" },
      onError,
    });
    expect(start.watchWrites).toBe(true);
    expect(start.systemPromptAppend).toContain("You own: src/auth.");

    const wrote = (paths: string[], toolCallId = "call-1") =>
      answerContextHook({
        store,
        row: rowA,
        request: { hook: "wrote", toolCallId, paths },
        onError,
        now: () => 5,
      });
    expect(await wrote(["src/auth/login.ts", "README.md"])).toStrictEqual({ messages: [] });
    const warned = await wrote(["src/billing/pay.ts", "src/auth/x.ts"]);
    expect(warned.warning).toBe(
      [
        "Outside your owns. The write went through, and each owner is told at its next turn:",
        `- src/billing/pay.ts: node "Billing" (${b}) owns it`,
        "Expect a merge conflict on these files, or leave them to their owner. If your brief " +
          'needs these files, ask your parent (to: "parent") to add them to your owns with ' +
          "update_node.",
      ].join("\n"),
    );
    // A replayed hook stores the notice once.
    await wrote(["src/billing/pay.ts"]);

    const owner = await answerContextHook({
      store,
      row: { id: b, cwd: "/wt/b" },
      request: { hook: "before_agent_start" },
      onError,
    });
    expect(owner.messages).toStrictEqual([
      `Node "Auth" (${a}) changed src/billing/pay.ts (your owns).`,
    ]);
    // Read once.
    const again = await answerContextHook({
      store,
      row: { id: b, cwd: "/wt/b" },
      request: { hook: "before_agent_start" },
      onError,
    });
    expect(again.messages).toStrictEqual([]);
    expect(onError).not.toHaveBeenCalled();
  });

  it("warns the HEAD writing into a live child's owns, and not once the child is done", async () => {
    const store = headStore();
    const a = await addChild(store, "Auth", { owns: ["src/auth"] });
    const write = () =>
      answerContextHook({
        store,
        row,
        request: { hook: "wrote", toolCallId: "c", paths: ["src/auth/a.ts"] },
        onError,
      });

    expect((await write()).warning).toContain(`- src/auth/a.ts: node "Auth" (${a}) owns it`);

    await store.transact(async (tx) => {
      const doc = await tx.read(PiChildDocs, childKey(h, a));
      if (doc !== undefined) await tx.put(PiChildDocs, childKey(h, a), { ...doc, state: "done" });
    });
    expect((await write()).warning).toBeUndefined();
  });

  it("does not watch a node no other live node shares owns with", async () => {
    const store = headStore();
    const a = await addChild(store, "Auth");
    const start = await answerContextHook({
      store,
      row: { id: a, cwd: "/wt/a" },
      request: { hook: "before_agent_start" },
      onError,
    });
    expect(start.watchWrites).toBeUndefined();
  });
});
