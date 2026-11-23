import { createThreadSync, inboxOf } from "@/features/sync";
import {
  assistantEntry,
  assistantMessage,
  threadView,
  toolResultEntry,
  userEntry,
} from "@/mocks/thread-fixtures";
import { describe, expect, it } from "vitest";
import {
  describeFailure,
  formatCount,
  queuedRows,
  reconcileRows,
  toRows,
  type TranscriptRow,
} from "./transcript-model";

const call = assistantMessage({
  content: [{ type: "toolCall", id: "c1", name: "read", arguments: { path: "a.ts" } }],
});

/** Transcript items as the store holds them, built through the real parse path. */
function synced(entries: readonly unknown[], docs: Record<string, unknown> = {}) {
  const sync = createThreadSync("t1");
  sync.applyValue(threadView({ entries, docs }));
  return sync;
}

function itemsOf(entries: readonly unknown[]) {
  return synced(entries).store.getState().items;
}

describe("toRows", () => {
  it("joins a tool result to the assistant message that called it", () => {
    const rows = toRows(
      itemsOf([
        userEntry(1, "read a.ts"),
        assistantEntry(2, call),
        toolResultEntry(3, { toolCallId: "c1", toolName: "read", text: "contents" }),
      ]),
    );
    expect(rows.map((row) => row.kind)).toEqual(["user", "assistant"]);
    const assistant = rows[1];
    if (assistant?.kind !== "assistant") throw new Error("expected an assistant row");
    expect(assistant.results.get("c1")?.content).toEqual([{ type: "text", text: "contents" }]);
  });

  it("turns missed entries into their own row", () => {
    const sync = synced([userEntry(4, "x")]);
    sync.applyValue(threadView({ entries: [userEntry(9, "y")], before: 8 }));
    const rows = toRows(sync.store.getState().items);
    expect(rows.map((row) => row.kind)).toEqual(["user", "gap", "user"]);
  });
});

describe("reconcileRows", () => {
  it("keeps unchanged rows and returns the same array when nothing changed", () => {
    const items = itemsOf([userEntry(1, "a"), assistantEntry(2, call)]);
    const first = reconcileRows([], toRows(items));
    expect(reconcileRows(first, toRows(items))).toBe(first);
  });

  it("rebuilds only the row whose tool result arrived", () => {
    const sync = synced([userEntry(1, "a"), assistantEntry(2, call)]);
    const before = reconcileRows([], toRows(sync.store.getState().items));
    const result = toolResultEntry(3, { toolCallId: "c1", toolName: "read", text: "done" });
    sync.applyOps([["p", ["entries"], 2, 0, [result]]]);
    const after = reconcileRows(before, toRows(sync.store.getState().items));
    expect(after[0]).toBe(before[0]);
    expect(after[1]).not.toBe(before[1]);
  });
});

describe("queuedRows", () => {
  it("shows the queued text", () => {
    const sync = synced([], {
      "pi.inbox": {
        items: [
          {
            id: 1,
            mode: "steer",
            createdAt: 0,
            submissionId: "s",
            content: [
              { type: "text", text: "look" },
              { type: "image", data: "AA==", mimeType: "image/png" },
            ],
          },
        ],
      },
    });
    const rows: TranscriptRow[] = queuedRows(inboxOf(sync.store.getState().docs).items);
    expect(rows).toEqual([{ kind: "queued", key: "queued-1", mode: "steer", text: "look" }]);
  });
});

describe("formatting", () => {
  it("groups token counts", () => {
    expect(formatCount(1234567)).toBe("1,234,567");
  });

  it("explains a failed run in words", () => {
    expect(describeFailure({ reason: "model_error", detail: "boom" })).toBe(
      "The model request failed. boom",
    );
  });
});
