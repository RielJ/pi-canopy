import { describe, expect, it } from "vitest";
import {
  contextTokensBefore,
  markerText,
  recordedPrices,
  type ReplayEntry,
  replacedEntries,
  replayCompaction,
} from "./replay";
import { assistantMessage, usage } from "./vcc-fixtures";

const WRAPPED = (summary: string) =>
  `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${summary}\n</summary>`;

function user(id: number, text: string): ReplayEntry {
  return { id, kind: "pi.user", model: [{ role: "user", content: text, timestamp: 0 }] };
}

/** An answer whose request read `contextTokens`: 100 fresh input tokens at $5/M, 10 output at $25/M. */
function said(id: number, text: string, contextTokens: number): ReplayEntry {
  const message = assistantMessage({ text });
  const read = contextTokens - 110;
  const cost = { input: 0.0005, output: 0.00025, cacheRead: 0, cacheWrite: 0, total: 0.00075 };
  return {
    id,
    kind: "pi.assistant",
    model: [
      {
        ...message,
        usage: { ...usage(read), input: 100, output: 10, totalTokens: contextTokens, cost },
      },
    ],
  };
}

function marker(id: number, head: number, summary: string): ReplayEntry {
  return {
    id,
    kind: "pi.compaction",
    head,
    model: [{ role: "user", content: WRAPPED(summary), timestamp: 0 }],
  };
}

/** Two compactions: the first keeps from 4, the second from 7. */
const visible: ReplayEntry[] = [
  user(1, "Build the export dialog for the reports page"),
  said(2, "reading", 1_000),
  user(3, "also add a countdown"),
  said(4, "on it", 2_000),
  marker(5, 4, "## Goal\nexport dialog"),
  user(6, "and a copy button"),
  said(7, "done", 3_000),
  marker(8, 7, "## Goal\nexport dialog, countdown, copy"),
];

describe("replacedEntries", () => {
  it("takes everything before the first kept entry when there is no earlier compaction", () => {
    expect(replacedEntries(visible, visible[4]!).map((e) => e.id)).toEqual([1, 2, 3]);
  });

  it("takes the earlier marker, then its kept entries up to this first kept one", () => {
    expect(replacedEntries(visible, visible[7]!).map((e) => e.id)).toEqual([5, 4, 6]);
  });
});

describe("replayCompaction", () => {
  it("compares the recorded summary with a pi-vcc one", () => {
    const row = replayCompaction({ conversationId: 9, visible, compaction: visible[4]! });
    expect(row).toMatchObject({ compactionId: 5, replaced: 3, contextTokens: 2_000 });
    expect(row.llmSummary).toBe("## Goal\nexport dialog");
    expect(row.vccSummary).toMatch(/^\[Task\] \(#1\)\nBuild the export dialog/);
  });

  it("builds on pi-vcc's own earlier summary when chained", () => {
    const first = replayCompaction({ conversationId: 9, visible, compaction: visible[4]! });
    const chained = new Map([[5, first.vccSummary]]);
    const second = replayCompaction({
      conversationId: 9,
      visible,
      compaction: visible[7]!,
      chained,
    });
    // The task comes from the chained summary's [Task] block; the LLM summary has none.
    expect(second.vccSummary).toMatch(/^\[Task\] \(#1\)/);
    const unchained = replayCompaction({ conversationId: 9, visible, compaction: visible[7]! });
    expect(unchained.vccSummary).not.toContain("[Task]");
  });
});

describe("recorded numbers", () => {
  it("reads prices, context tokens and marker text from the entries", () => {
    expect(recordedPrices(visible)).toEqual({ input: 5e-6, output: 25e-6 });
    expect(contextTokensBefore(visible, 8)).toBe(3_000);
    expect(contextTokensBefore([user(1, "hi")], 2)).toBeUndefined();
    expect(markerText(visible[4]!)).toBe("## Goal\nexport dialog");
  });
});
