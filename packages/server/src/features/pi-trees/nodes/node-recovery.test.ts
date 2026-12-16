import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createOutbox } from "@/features/engine/outbox/outbox";
import { IN_MEMORY, openStore, type Store } from "@/features/store/open-store";
import { interruptedNote, queueInterruptedNote } from "./node-recovery";

let store: Store;

beforeEach(async () => {
  store = await openStore({
    path: IN_MEMORY,
    onListenerError: (error) => {
      throw error;
    },
  });
});

afterEach(() => store.close());

describe("queueInterruptedNote", () => {
  it("queues one note per node until it is sent, then one per later crash", () => {
    const outbox = createOutbox({ store, now: () => 1 });
    queueInterruptedNote({ store, nodeId: "pt_1", at: 1_000 });
    queueInterruptedNote({ store, nodeId: "pt_1", at: 2_000 });
    queueInterruptedNote({ store, nodeId: "pt_2", at: 2_000 });

    const pending = outbox.pending();
    expect(pending.map((row) => [row.delivery.nodeId, row.delivery.requestId])).toEqual([
      ["pt_1", "interrupted:pt_1:1000"],
      ["pt_2", "interrupted:pt_2:2000"],
    ]);
    expect(pending[0]?.delivery).toMatchObject({
      kind: "prompt",
      text: interruptedNote(1_000),
      whenBusy: "followUp",
    });
    expect(interruptedNote(1_000)).toContain("1970-01-01T00:00:01.000Z");
    expect(interruptedNote(1_000)).toContain("git status");

    for (const row of pending) outbox.markSent(row.id);
    queueInterruptedNote({ store, nodeId: "pt_1", at: 3_000 });
    expect(outbox.pending().map((row) => row.delivery.requestId)).toEqual([
      "interrupted:pt_1:3000",
    ]);
  });
});
