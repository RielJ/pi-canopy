import type { OrdinalEntry } from "@pi-canopy/host/protocol/session-entries";
import { expect, it } from "vitest";
import { EntryKeySchema } from "@/features/harness/port/ids";
import { forkPath } from "../fork-path";

function chain(rows: readonly { id: string; type?: string; message?: object }[]): OrdinalEntry[] {
  return rows.map(({ id, type = "message", message }, index) => ({
    // A torn line left a gap: ordinals start at 5.
    ordinal: index + 5,
    entry: {
      type,
      id,
      parentId: rows[index - 1]?.id ?? null,
      timestamp: "2026-12-22T00:00:00.000Z",
      ...(message === undefined ? {} : { message }),
    },
  }));
}

const call = (id: string) => ({ type: "toolCall", id, name: "read", arguments: { path: "a" } });
const result = (toolCallId: string) => ({ role: "toolResult", toolCallId, content: [] });
const usage = { input: 5, output: 1 };

const entries = chain([
  { id: "model", type: "model_change" },
  { id: "u1", message: { role: "user", content: "go", timestamp: 1 } },
  { id: "a1", message: { role: "assistant", content: [call("c1"), call("c2")], usage } },
  { id: "r1", message: result("c1") },
  { id: "marker", type: "custom" },
  { id: "r2", message: result("c2") },
  { id: "a2", message: { role: "assistant", content: [{ type: "text", text: "x" }], usage } },
  { id: "u2", message: { role: "user", content: "more", timestamp: 2 } },
]);
const at = (key: string) =>
  forkPath({ entries, at: EntryKeySchema.parse(key) })?.map(({ entry }) => entry.id);

it("ends at the entry, with a reply's tool results", () => {
  expect(at("u1")).toEqual(["model", "u1"]);
  expect(at("a1")).toEqual(["model", "u1", "a1", "r1", "marker", "r2"]);
  expect(at("a2")).toEqual(["model", "u1", "a1", "r1", "marker", "r2", "a2"]);
  expect(at("a2:usage")).toEqual(at("a2"));
});

it("knows only the keys the transcript shows", () => {
  expect(at("nope")).toBeUndefined();
  expect(at("r1")).toBeUndefined();
  expect(at("model")).toBeUndefined();
  expect(at("u1:usage")).toBeUndefined();
});

it("takes the whole branch without an entry, numbered from 1", () => {
  const path = forkPath({ entries });
  expect(path?.map(({ ordinal }) => ordinal)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  expect(forkPath({ entries: [] })).toEqual([]);
});
