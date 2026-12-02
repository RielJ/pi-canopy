import { describe, expect, it } from "vitest";
import { TranscriptBuilder } from "./vcc-fixtures";
import { clipTask, splitTask, TASK_CHARS_MAX, taskBlock, vccInput } from "./vcc-input";
import { vccSummary } from "./vcc-summary";

const WRAPPED = (summary: string) =>
  `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${summary}\n</summary>`;

/** A node brief longer than pi-vcc's 300-char user lines, with a requirement near the end. */
const BRIEF = `# Ticket 01\n\n${"Requirement: keep the route on the map. ".repeat(40)}\nLast rule: never mint while the menu renders.`;

describe("the [Task] block", () => {
  it("carries the thread's first user message verbatim at the top of the summary", () => {
    const t = new TranscriptBuilder(700);
    t.user(BRIEF);
    t.user("injected note", "canopy.node_message");
    t.call({ name: "read", args: { path: "a.ts" }, result: "x" });
    const input = vccInput(t.entries);
    expect(input.task).toEqual({ entryId: 700, text: BRIEF });
    const summary = vccSummary(input);
    expect(summary.startsWith(`${taskBlock({ entryId: 700, text: BRIEF })}\n\n`)).toBe(true);
    expect(summary).toContain("Last rule: never mint while the menu renders.");
  });

  it("is not taken from a later message after an LLM summary with no [Task] block", () => {
    const t = new TranscriptBuilder(900);
    t.add("pi.compaction", [
      {
        role: "user",
        content: [{ type: "text", text: WRAPPED("## Goal\nBuild it") }],
        timestamp: 0,
      },
    ]);
    t.user("Head sent you a message can you read it");
    const input = vccInput(t.entries);
    expect(input.task).toBeUndefined();
    expect(input.previousSummary).toBe("## Goal\nBuild it");
  });

  it("is taken from a feature brief entry", () => {
    const t = new TranscriptBuilder(40);
    t.user("Build the export dialog", "canopy.feature_brief");
    expect(vccInput(t.entries).task).toEqual({ entryId: 40, text: "Build the export dialog" });
  });

  it("is not taken from an injected canopy entry", () => {
    const t = new TranscriptBuilder();
    t.user("[Message from head] look at this", "canopy.node_message");
    expect(vccInput(t.entries).task).toBeUndefined();
  });

  it("survives a second compaction unchanged, and is not merged into pi-vcc's sections", () => {
    const first = new TranscriptBuilder(700);
    first.user(BRIEF);
    first.call({ name: "read", args: { path: "a.ts" }, result: "x" });
    const summary1 = vccSummary(vccInput(first.entries));

    const second = new TranscriptBuilder(900);
    second.add("pi.compaction", [
      { role: "user", content: [{ type: "text", text: WRAPPED(summary1) }], timestamp: 0 },
    ]);
    second.user("now add the countdown");
    const input2 = vccInput(second.entries);
    expect(input2.task).toEqual({ entryId: 700, text: BRIEF });
    expect(input2.previousSummary).not.toContain("[Task]");
    const summary2 = vccSummary(input2);
    expect(summary2.match(/\[Task\]/g)).toHaveLength(1);
    expect(splitTask(summary2).task).toEqual({ entryId: 700, text: BRIEF });
  });

  it("clips a long task once, with a recall pointer, and keeps the clipped text on carry-over", () => {
    const long = "x".repeat(TASK_CHARS_MAX + 500);
    const clipped = clipTask({ entryId: 5, text: long });
    expect(clipped.text).toBe(`${"x".repeat(TASK_CHARS_MAX)}\n...(500 more chars: recall #5)`);
    const carried = splitTask(`${taskBlock(clipped)}\n\nrest`);
    expect(carried).toEqual({ task: clipped, rest: "rest" });
  });
});
