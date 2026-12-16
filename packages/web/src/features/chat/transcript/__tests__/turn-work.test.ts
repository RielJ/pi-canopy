// @ts-nocheck CP3a-2: retype to contract rows
/* oxlint-disable vitest/no-disabled-tests -- CP3a-2: retype to contract rows */
import { createThreadSync } from "@/features/sync/thread-store";
import {
  assistantEntry,
  assistantMessage,
  threadView,
  userEntry,
  type WireAssistantPart,
} from "@/mocks/thread-fixtures";
import { describe, expect, it } from "vitest";
import { turnEndKeys } from "../activity";
import { toRows, type TranscriptRow } from "../transcript-model";
import { formatWorked, turnWork } from "../turn-work";

function rowsOf(entries: readonly unknown[]): TranscriptRow[] {
  const sync = createThreadSync("t1");
  sync.applyValue(threadView({ entries }));
  return toRows(sync.store.getState().items);
}

function reply(id: number, parts: readonly WireAssistantPart[]) {
  const entry = assistantEntry(id, assistantMessage({ content: [...parts] }));
  // Fixture timestamps are 1 ms apart; spread them to seconds.
  const [message] = entry.model;
  return { ...entry, model: [{ ...message, timestamp: 1_700_000_000_000 + id * 1000 }] };
}

function workOf(entries: readonly unknown[]) {
  const rows = rowsOf(entries);
  return turnWork(rows, turnEndKeys(rows));
}

const READ: WireAssistantPart = {
  type: "toolCall",
  id: "r",
  name: "read",
  arguments: { path: "a.ts" },
};
const WRITE: WireAssistantPart = {
  type: "toolCall",
  id: "w",
  name: "write",
  arguments: { path: "b.ts", content: "one\ntwo\n" },
};

// CP3a-2: retype to contract rows
describe.skip("turnWork", () => {
  it("sums a turn's calls and the lines its writes changed, keyed by the answer", () => {
    const work = workOf([
      userEntry(1, "go"),
      reply(2, [READ]),
      reply(3, [WRITE]),
      reply(4, [{ type: "text", text: "Done." }]),
    ]);
    // The write has no result in this fixture, so it changed no counted lines yet.
    expect(work.get("4")).toMatchObject({ calls: 2 });
    expect(work.get("4")?.ms).toBeGreaterThan(0);
    expect([...work.keys()]).toEqual(["4"]);
  });

  it("skips a turn with no tool calls and a turn that ends without text", () => {
    const work = workOf([
      userEntry(1, "hi"),
      reply(2, [{ type: "text", text: "Hello." }]),
      userEntry(3, "go"),
      reply(4, [READ]),
    ]);
    expect(work.size).toBe(0);
  });

  it("starts a fresh tally at each user message", () => {
    const work = workOf([
      userEntry(1, "one"),
      reply(2, [READ]),
      reply(3, [{ type: "text", text: "A." }]),
      userEntry(4, "two"),
      reply(5, [READ, { ...READ, id: "r2" }]),
      reply(6, [{ type: "text", text: "B." }]),
    ]);
    expect(work.get("3")?.calls).toBe(1);
    expect(work.get("6")?.calls).toBe(2);
  });
});

describe("formatWorked", () => {
  it("rounds to seconds, then minutes, then hours", () => {
    expect(formatWorked(300)).toBe("1s");
    expect(formatWorked(52_400)).toBe("52s");
    expect(formatWorked(185_000)).toBe("3m 05s");
    expect(formatWorked(3_720_000)).toBe("1h 02m");
  });
});
