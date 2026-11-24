import type { ForkGroupView } from "@pi-canopy/shared/api/views";
import { describe, expect, it } from "vitest";
import { createThreadSync } from "./thread-store";
import { liveOf } from "./thread-view";
import { assistantEntry, assistantMessage, threadView, userEntry } from "@/mocks/thread-fixtures";

function entryIds(items: readonly { kind: string; entry?: { id: number } }[]) {
  return items.map((item) => (item.kind === "entry" ? item.entry?.id : item.kind));
}

describe("thread store", () => {
  it("builds the transcript from thread.value, then thread.ops", () => {
    const sync = createThreadSync("t1");
    sync.applyValue(threadView({ entries: [userEntry(1, "hi")], docs: { "pi.live": {} } }));
    expect(sync.store.getState().loaded).toBe(true);
    expect(entryIds(sync.store.getState().items)).toEqual([1]);

    // A token: only the live doc changes; entries keep their array.
    const itemsBefore = sync.store.getState().items;
    const partial = assistantMessage({ content: [{ type: "text", text: "Hell" }] });
    sync.applyOps([["s", ["docs", "pi.live", "generation"], { attempt: 0, message: partial }]]);
    expect(sync.store.getState().items).toBe(itemsBefore);
    expect(liveOf(sync.store.getState().docs).generation?.message?.content).toEqual([
      { type: "text", text: "Hell" },
    ]);

    // The message lands as an entry, and the generation clears.
    const done = assistantMessage({ content: [{ type: "text", text: "Hello" }] });
    sync.applyOps([
      ["p", ["entries"], 1, 0, [assistantEntry(2, done)]],
      ["d", ["docs", "pi.live", "generation"]],
    ]);
    const state = sync.store.getState();
    expect(entryIds(state.items)).toEqual([1, 2]);
    expect(liveOf(state.docs).generation).toBeUndefined();
    expect(sync.resumeFrom()).toBe("3");
  });

  it("keeps entries a later window dropped, and marks a missed range as a gap", () => {
    const sync = createThreadSync("t1");
    sync.applyValue(threadView({ entries: [userEntry(1, "a"), userEntry(2, "b")] }));
    // A reconnect whose window starts past what the client has.
    sync.applyValue(threadView({ entries: [userEntry(9, "z")], before: 8 }));
    expect(entryIds(sync.store.getState().items)).toEqual([1, 2, "gap", 9]);
    expect(sync.resumeFrom()).toBe("10");
  });

  it("replaces the fork groups on each thread.forks", () => {
    const sync = createThreadSync("t1");
    expect(sync.store.getState().forks).toEqual([]);
    const group: ForkGroupView = {
      id: "g1",
      anchorEntryId: "4",
      state: "open",
      settled: 0,
      total: 1,
      branches: [
        {
          id: "f1",
          title: "Try A",
          kind: "fork",
          status: { kind: "idle" },
          canComplete: false,
          canReopen: false,
          pulled: false,
          waitsOn: [],
        },
      ],
    };
    sync.applyForks([group]);
    expect(sync.store.getState().forks).toEqual([group]);
    sync.applyForks([{ ...group, id: "g2" }]);
    expect(sync.store.getState().forks.map((g) => g.id)).toEqual(["g2"]);
    sync.applyForks([]);
    expect(sync.store.getState().forks).toEqual([]);
  });

  it("reports a malformed value instead of throwing", () => {
    const sync = createThreadSync("t1");
    sync.applyValue({ entries: "nope" });
    expect(sync.store.getState().loaded).toBe(false);
    expect(sync.store.getState().error).toMatch(/ConversationView/);
    expect(sync.resumeFrom()).toBeUndefined();
  });
});
