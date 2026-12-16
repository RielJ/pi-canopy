import { describe, expect, it, vi } from "vitest";
import { memoryTreeStore } from "@/features/engine/ports/testing/memory-ports";
import type { TreeReader } from "@/features/engine/ports/tree-store";
import { AskDocs, treeDoc } from "@/features/journal/node-messages/node-message-docs";
import { newPiNodeId } from "../ids";
import { answerContextHook } from "./context-hook";

const row = { id: newPiNodeId(), cwd: "/repo" };
const h = row.id;

describe("answerContextHook", () => {
  it("answers before_agent_start with the prompt text and session_compact with the asks", async () => {
    const store = memoryTreeStore();
    store.addNode({
      id: h,
      treeId: h,
      parentId: undefined,
      projectId: "p",
      title: "H",
      role: "plain_root",
    });
    await store.transact((tx) =>
      tx.put(AskDocs, treeDoc(h, "k"), { askId: "k", from: h, to: h, question: "q", at: 1 }),
    );
    const onError = vi.fn<(error: unknown) => void>();
    const start = await answerContextHook({ store, row, hook: "before_agent_start", onError });
    expect(start.systemPromptAppend).toMatch(/^\n\n\[canopy\] You are node "H" \(pt_/);
    const compact = await answerContextHook({ store, row, hook: "session_compact", onError });
    expect(compact.summaryAppend).toMatch(/^\n\n\[Coordination\]/);
    expect(onError).not.toHaveBeenCalled();
  });

  it("gives no text when the store read fails, and reports the error", async () => {
    const failure = new Error("db gone");
    const store: TreeReader = {
      node: () => Promise.reject(failure),
      members: () => Promise.resolve([]),
      heads: () => Promise.resolve([]),
      read: () => Promise.resolve(undefined),
      list: () => Promise.resolve([]),
    };
    const onError = vi.fn<(error: unknown) => void>();
    const reply = await answerContextHook({ store, row, hook: "before_agent_start", onError });
    expect(reply).toStrictEqual({ messages: [] });
    expect(onError).toHaveBeenCalledWith(failure);
  });
});
