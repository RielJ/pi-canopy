import { assistantRow, textPart, toolCall } from "@/mocks/row-builder";
import { userEntry } from "@/mocks/thread-fixtures";
import type { AssistantPart } from "@pi-canopy/shared/contract/transcript/transcript-parts";
import type { TranscriptRow } from "@pi-canopy/shared/contract/transcript/transcript-rows";
import { describe, expect, it } from "vitest";
import { turnEndKeys } from "../activity";
import { formatWorked, turnWork } from "../turn-work";

/** A reply whose `at` is `id` seconds after the epoch, so a turn's time spans whole seconds. */
function reply(id: number, parts: readonly AssistantPart[]) {
  return { ...assistantRow({ seq: id, parts }), at: 1_700_000_000_000 + id * 1000 };
}

function workOf(rows: readonly TranscriptRow[]) {
  return turnWork(rows, turnEndKeys(rows));
}

const READ = toolCall({ id: "r", name: "read", args: { path: "a.ts" }, status: "done" });
const WRITE = toolCall({
  id: "w",
  name: "write",
  args: { path: "b.ts", content: "one\ntwo\n" },
  status: "done",
  diffStat: { added: 2, removed: 0 },
});

describe("turnWork", () => {
  it("sums a turn's calls and the lines its writes changed, keyed by the answer", () => {
    const work = workOf([
      userEntry(1, "go"),
      reply(2, [READ]),
      reply(3, [WRITE]),
      reply(4, [textPart("Done.")]),
    ]);
    expect(work.get("a4")).toMatchObject({ calls: 2, files: 1, added: 2, removed: 0 });
    expect(work.get("a4")?.ms).toBeGreaterThan(0);
    expect([...work.keys()]).toEqual(["a4"]);
  });

  it("skips a turn with no tool calls and a turn that ends without text", () => {
    const work = workOf([
      userEntry(1, "hi"),
      reply(2, [textPart("Hello.")]),
      userEntry(3, "go"),
      reply(4, [READ]),
    ]);
    expect(work.size).toBe(0);
  });

  it("starts a fresh tally at each user message", () => {
    const work = workOf([
      userEntry(1, "one"),
      reply(2, [READ]),
      reply(3, [textPart("A.")]),
      userEntry(4, "two"),
      reply(5, [READ, { ...READ, id: "r2" }]),
      reply(6, [textPart("B.")]),
    ]);
    expect(work.get("a3")?.calls).toBe(1);
    expect(work.get("a6")?.calls).toBe(2);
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
