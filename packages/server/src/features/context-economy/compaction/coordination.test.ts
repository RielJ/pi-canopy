import type { JsonObject, JsonValue, Message, ToolCall } from "@earendil-works/pi-ai";
import {
  CHILD_QUESTION_ENTRY_KIND,
  type ChildQuestionEntryData,
} from "@pi-canopy/shared/threads/transcript-entries";
import { describe, expect, it } from "vitest";
import { briefUpdateMessage } from "@/features/threads/tree-edit/brief-change";
import {
  COORDINATION_HEADER,
  type CoordinationEntry,
  coordinationBlock,
  stripCoordination,
} from "./coordination";
import { authoredMessages } from "./user-words";
import { assistantMessage } from "./vcc-fixtures";
import { vccInput } from "./vcc-input";
import { vccSummary } from "./vcc-summary";

/** Entries with increasing ids, including `data` and tool-result `details`. */
class Coordination {
  readonly entries: CoordinationEntry[] = [];
  #id = 10;
  #calls = 0;

  add(kind: string, model?: readonly Message[], data?: unknown): number {
    const id = this.#id++;
    this.entries.push({ id, kind, ...(model === undefined ? {} : { model }), data });
    return id;
  }

  user(text: string): number {
    return this.add("pi.user", [{ role: "user", content: text, timestamp: 0 }]);
  }

  /** A tool call; with `result`, its result entry too. Returns the call's entry id. */
  call(
    name: string,
    args: JsonObject,
    result?: { text: string; details?: JsonValue; isError?: boolean },
  ): number {
    const call: ToolCall = { type: "toolCall", id: `c${++this.#calls}`, name, arguments: args };
    const id = this.add("pi.assistant", [assistantMessage({ calls: [call] })]);
    if (result !== undefined) {
      this.add("pi.tool-result", [
        {
          role: "toolResult",
          toolCallId: call.id,
          toolName: name,
          content: [{ type: "text", text: result.text }],
          details: result.details,
          isError: result.isError ?? false,
          timestamp: 0,
        },
      ]);
    }
    return id;
  }

  question(askId: string, title: string, question: string): number {
    const data: ChildQuestionEntryData = {
      fromThreadId: "t-docs",
      title,
      summary: question,
      askId,
    };
    return this.add(
      CHILD_QUESTION_ENTRY_KIND,
      [{ role: "user", content: `[Question from "${title}"] ${question}`, timestamp: 0 }],
      data,
    );
  }
}

const USER_RESULT =
  "The user sees your question. Stop here and do not answer it yourself; their reply arrives as the next message.";

describe("coordinationBlock", () => {
  it("keeps answered and pending asks both ways and the latest brief pointer, not its diff", () => {
    const c = new Coordination();
    c.user("Start on your brief in canopy_context.");
    const answered = c.call(
      "ask",
      { to: "parent", kind: "code", question: "Which port does the waiter use?" },
      {
        text: '[Answer from "Root" (thread:r1)]\n\nPort 8080.\n\n[Tree news] digest',
        details: { answeredBy: { kind: "node" }, answer: "Port 8080." },
      },
    );
    c.user(briefUpdateMessage({ editor: "Root", before: "old line", after: "first line" }));
    const latest = c.user(
      briefUpdateMessage({ editor: "Root", before: "first line", after: "Secret-new-line" }),
    );
    const toUser = c.call(
      "ask",
      { to: "you", kind: "product", question: "Warm or cold palette?" },
      { text: USER_RESULT, details: { routedTo: "you", askId: "x:c2", question: "q" } },
    );
    const userReply = c.user("Warm, please.");
    const pending = c.call("ask", { to: "t-docs", kind: "code", question: "Where do docs go?" });
    const incoming = c.question("t-docs:a1", "Docs", "Which token names?");
    const openIncoming = c.question("t-docs:a2", "Docs", "And the colors?");
    const reply = c.call(
      "reply",
      { askId: "t-docs:a1", answer: "Use --canopy-*." },
      { text: "Answer delivered." },
    );
    const cut = c.add("pi.user", [{ role: "user", content: "kept", timestamp: 0 }]);

    const block = coordinationBlock({ entries: c.entries, before: cut });
    expect(block.startsWith(COORDINATION_HEADER)).toBe(true);
    expect(block).toContain(
      `Latest brief change (#${latest}): [Brief updated by "Root"] Your brief in canopy_context changed;`,
    );
    expect(block).not.toContain("Secret-new-line");
    expect(block).toContain(`#${answered} You asked parent: Which port does the waiter use?`);
    expect(block).toContain('from "Root" (thread:r1)): Port 8080.');
    expect(block).not.toContain("[Tree news]");
    expect(block).toContain(`#${toUser} You asked the user: Warm or cold palette?`);
    expect(block).toContain(`The user's next message (#${userReply}): Warm, please.`);
    expect(block).toContain(`#${pending} You asked t-docs: Where do docs go?\n  Pending`);
    expect(block).toContain(`#${incoming} "Docs" asked you (askId t-docs:a1): Which token names?`);
    expect(block).toContain(`You replied (#${reply}): Use --canopy-*.`);
    expect(block).toContain(
      `#${openIncoming} "Docs" asked you (askId t-docs:a2): And the colors?\n  Pending`,
    );
    // Brief updates are the server's: the user-words block leaves them out.
    expect(authoredMessages(c.entries, cut).map((m) => m.text)).toEqual([
      "Start on your brief in canopy_context.",
      "Warm, please.",
    ]);
  });

  it("counts an answer after the cut, and lists only questions before it", () => {
    const c = new Coordination();
    const asked = c.question("t-docs:a1", "Docs", "Which token names?");
    const cut = c.user("kept");
    c.call("reply", { askId: "t-docs:a1", answer: "Use --canopy-*." }, { text: "ok" });
    c.question("t-docs:a2", "Docs", "Asked after the cut");
    const block = coordinationBlock({ entries: c.entries, before: cut });
    expect(block).toContain(`#${asked} "Docs"`);
    expect(block).toContain("You replied");
    expect(block).not.toContain("Asked after the cut");
  });

  it("leaves an ask open while its reply is refused or still running", () => {
    const c = new Coordination();
    c.question("t-docs:a1", "Docs", "Which token names?");
    c.call(
      "reply",
      { askId: "t-docs:a1", answer: "Refused answer" },
      { text: "No open question with askId t-docs:a1.", isError: true },
    );
    c.question("t-docs:a2", "Docs", "Which font?");
    c.call("reply", { askId: "t-docs:a2", answer: "In-flight answer" });
    const block = coordinationBlock({ entries: c.entries, before: 100 });
    expect(block).not.toContain("Refused answer");
    expect(block).not.toContain("In-flight answer");
    expect(block.match(/Pending: no answer yet\./g)).toHaveLength(2);

    const retry = c.call(
      "reply",
      { askId: "t-docs:a1", answer: "Use --canopy-*." },
      { text: "ok" },
    );
    expect(coordinationBlock({ entries: c.entries, before: 100 })).toContain(
      `You replied (#${retry}): Use --canopy-*.`,
    );
  });

  it("is empty with nothing to keep", () => {
    const c = new Coordination();
    c.user("hello");
    c.call("read", { path: "a.ts" }, { text: "x" });
    expect(coordinationBlock({ entries: c.entries, before: 100 })).toBe("");
  });

  it("drops the oldest answered asks first to fit its cap and names them", () => {
    const c = new Coordination();
    const ids: number[] = [];
    for (let i = 0; i < 6; i++) {
      ids.push(
        c.call(
          "ask",
          { to: "parent", kind: "code", question: `Question ${i} ${"q".repeat(300)}` },
          { text: `[Answer from "Root"]\n\nAnswer ${i}`, details: { answer: `Answer ${i}` } },
        ),
      );
    }
    const open = c.call("ask", { to: "parent", kind: "code", question: "Still open?" });
    const block = coordinationBlock({ entries: c.entries, before: 1_000, max: 1_400 });
    expect(block.length).toBeLessThanOrEqual(1_400);
    expect(block).toContain(`#${open} You asked parent: Still open?\n  Pending`);
    expect(block).toContain("Answer 5");
    expect(block).not.toContain("Answer 0");
    expect(block).toContain(`Older asks, not shown: #${ids[0]}`);
    expect(block.endsWith("[/Coordination]")).toBe(true);
  });
});

describe("the coordination block in a summary", () => {
  it("survives the summary cap and is replaced, not repeated, by the next compaction", () => {
    const c = new Coordination();
    c.user("Start on your brief in canopy_context.");
    c.call(
      "ask",
      { to: "parent", kind: "code", question: "Which port?" },
      {
        text: '[Answer from "Root"]\n\nPort 8080.',
        details: { answer: "Port 8080." },
      },
    );
    for (let i = 0; i < 40; i++)
      c.call("bash", { command: `echo ${i}` }, { text: "y".repeat(2_000) });
    const block = coordinationBlock({ entries: c.entries, before: 1_000 });
    const first = vccSummary(vccInput(c.entries), { authored: [] }, block);
    expect(first).toContain("Port 8080.");
    expect(first.split(COORDINATION_HEADER)).toHaveLength(2);
    // The next compaction reads the earlier summary without the block and adds a fresh one.
    expect(stripCoordination(first)).not.toContain(COORDINATION_HEADER);
    const marker: CoordinationEntry = {
      id: 5_000,
      kind: "pi.compaction",
      model: [
        {
          role: "user",
          content: `The conversation history before this point was compacted into the following summary:\n\n<summary>\n${first}\n</summary>`,
          timestamp: 0,
        },
      ],
    };
    const second = vccSummary(vccInput([marker]), { authored: [] }, block);
    expect(second.split(COORDINATION_HEADER)).toHaveLength(2);
  });
});
