import { createThreadSync } from "@/features/sync/thread-store";
import { inboxOf } from "@/features/sync/thread-view";
import {
  assistantEntry,
  assistantMessage,
  pulledSummaryEntry,
  synthesisEntry,
  threadView,
  toolResultEntry,
  userEntry,
} from "@/mocks/thread-fixtures";
import {
  CHILD_QUESTION_ENTRY_KIND,
  PARENT_ANSWER_ENTRY_KIND,
  QUESTION_ANSWERED_ENTRY_KIND,
  ROLL_UP_ENTRY_KIND,
  TREE_DONE_ENTRY_KIND,
} from "@pi-canopy/shared/threads/transcript-entries";
import { OUTPUT_LIMIT_NOTICE } from "@pi-canopy/shared/threads/output-limit";
import { FINISH_TOOL_NAME } from "@pi-canopy/shared/journal/finish";
import { PROPOSE_THREADS_TOOL_NAME } from "@pi-canopy/shared/threads/agent-tools";
import { Lexer } from "marked";
import { describe, expect, it, vi } from "vitest";
import {
  describeFailure,
  formatCount,
  formatTokens,
  activeOutlineItem,
  headingsOf,
  inheritedTokens,
  OUTPUT_LIMIT_REPLY_TEXT,
  OUTPUT_LIMIT_ROW_TEXT,
  outlineItems,
  hasOutline,
  outlineOf,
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

  it("reads a pulled summary as its own row, not a user message, and skips one it cannot read", () => {
    const data = { fromThreadId: "t-lit", title: "Map literals", summary: "Use `#{}`." };
    const rows = toRows(
      itemsOf([
        pulledSummaryEntry(1, data),
        { ...pulledSummaryEntry(2, data), data: { title: 3 } },
      ]),
    );
    expect(rows).toEqual([{ kind: "pulled", key: "1", via: "pull", ...data }]);
    expect(outlineOf(rows)).toEqual([]);
  });

  it("reads a sub-head's roll-up as a pulled row marked roll_up (thread-structure FR-L2)", () => {
    const data = { fromThreadId: "t-area", title: "UI area", summary: "All views themed." };
    const rows = toRows(itemsOf([{ ...pulledSummaryEntry(1, data), kind: ROLL_UP_ENTRY_KIND }]));
    expect(rows).toEqual([{ kind: "pulled", key: "1", via: "roll_up", ...data }]);
  });

  it("reads the HEAD's tree-done note as a pulled row marked tree_done (thread-structure FR-L6)", () => {
    const data = { fromThreadId: "t-b", title: "B", summary: "B shipped." };
    const rows = toRows(itemsOf([{ ...pulledSummaryEntry(1, data), kind: TREE_DONE_ENTRY_KIND }]));
    expect(rows).toEqual([{ kind: "pulled", key: "1", via: "tree_done", ...data }]);
  });

  it("reads a child's question and a parent's answer as quiet rows (thread-structure FR-E1)", () => {
    const question = { fromThreadId: "t-child", title: "Tokens", summary: "Which teal?" };
    const answer = { fromThreadId: "t-area", title: "UI area", summary: "The brand teal." };
    const rows = toRows(
      itemsOf([
        { ...pulledSummaryEntry(1, question), kind: CHILD_QUESTION_ENTRY_KIND },
        { ...pulledSummaryEntry(2, answer), kind: PARENT_ANSWER_ENTRY_KIND },
      ]),
    );
    expect(rows).toEqual([
      { kind: "pulled", key: "1", via: "question", ...question },
      { kind: "pulled", key: "2", via: "answer", ...answer },
    ]);
  });

  it("puts a Done thread's answer under the question it answered from a read-only copy (C5b)", () => {
    const question = { fromThreadId: "7", title: "07 Rest stops", summary: "May I add it?" };
    const displayOnly = (id: number, kind: string, data: unknown) => ({
      id,
      conversationId: 1,
      kind,
      data,
    });
    const rows = toRows(
      itemsOf([
        displayOnly(1, CHILD_QUESTION_ENTRY_KIND, { ...question, askId: "7:c1" }),
        displayOnly(2, CHILD_QUESTION_ENTRY_KIND, { ...question, askId: "7:c2" }),
        displayOnly(3, QUESTION_ANSWERED_ENTRY_KIND, { askId: "7:c1", answer: "Yes, add it." }),
        displayOnly(4, CHILD_QUESTION_ENTRY_KIND, { ...question, askId: "7:c3" }),
        // Quoted from the thread's records without waking it.
        displayOnly(5, QUESTION_ANSWERED_ENTRY_KIND, {
          askId: "7:c3",
          answer: "After 30 minutes idle.",
          source: "d/docs/1",
        }),
      ]),
    );
    expect(rows).toEqual([
      {
        kind: "pulled",
        key: "1",
        via: "question",
        ...question,
        answer: { text: "Yes, add it.", from: "copy" },
      },
      // Not answered yet: the question alone.
      { kind: "pulled", key: "2", via: "question", ...question },
      {
        kind: "pulled",
        key: "4",
        via: "question",
        ...question,
        answer: { text: "After 30 minutes idle.", from: "records" },
      },
    ]);
  });

  it("reads a tree milestone as one line, not the driver's user message (multi-tree Grow FR-V5)", () => {
    const data = { rootId: "root-a", title: "Schema", event: "merged", text: "Schema merged." };
    const model = {
      role: "user",
      content: [{ type: "text", text: "Schema merged." }],
      timestamp: 1,
    };
    const rows = toRows(
      itemsOf([
        { id: 1, conversationId: 1, kind: "canopy.tree_milestone", data, messages: [model] },
        { id: 2, conversationId: 1, kind: "canopy.tree_milestone", data: { rootId: "" } },
      ]),
    );
    expect(rows).toEqual([
      { kind: "milestone", key: "1", rootId: "root-a", title: "Schema", text: "Schema merged." },
    ]);
  });

  it("reads a stopped reopen as a notice listing its verdicts (thread-structure FR-R1)", () => {
    const verdicts = [
      { tag: "tests", feedback: "Dark mode fails." },
      { tag: "tests", feedback: "Still fails." },
    ];
    const data = { cause: "reopen_stopped", text: "Looping.", verdicts };
    const rows = toRows(itemsOf([{ id: 1, conversationId: 1, kind: "canopy.notice", data }]));
    expect(rows).toEqual([
      { kind: "notice", key: "1", notice: "reopen_stopped", text: "Looping.", verdicts },
    ]);
  });

  it("reads a merge-conflict notice, and skips a canopy.notice it cannot read", () => {
    const conflict = {
      cause: "merge_conflict",
      text: "The build could not start.",
      dependency: "canopy/a",
      branch: "canopy/b",
      files: ["x.ts"],
    } as const;
    const rows = toRows(
      itemsOf([
        { id: 1, conversationId: 1, kind: "canopy.notice", data: conflict },
        { id: 2, conversationId: 1, kind: "canopy.notice", data: { cause: "future_cause" } },
      ]),
    );
    expect(rows).toEqual([
      {
        kind: "notice",
        key: "1",
        notice: "merge_conflict",
        text: "Merging canopy/a into canopy/b conflicted",
        files: ["x.ts"],
      },
    ]);
  });

  it("reads skill_missing and extension_failed notices as their text (FR-S7, FR-E10)", () => {
    const rows = toRows(
      itemsOf([
        {
          id: 1,
          conversationId: 1,
          kind: "canopy.notice",
          data: { cause: "skill_missing", text: "Skill tdd is missing.", skills: ["tdd"] },
        },
        {
          id: 2,
          conversationId: 1,
          kind: "canopy.notice",
          data: { cause: "extension_failed", text: "Extension e1 failed.", extensionId: "e1" },
        },
      ]),
    );
    expect(rows).toEqual([
      { kind: "notice", key: "1", notice: "skill_missing", text: "Skill tdd is missing." },
      { kind: "notice", key: "2", notice: "extension_failed", text: "Extension e1 failed." },
    ]);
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

  it("abbreviates token counts for the usage footer", () => {
    expect(
      [0, 412, 999, 1000, 1840, 9600, 9949, 9950, 12_288, 128_000, 471_400, 999_499, 999_500].map(
        formatTokens,
      ),
    ).toEqual([
      "0",
      "412",
      "999",
      "1k",
      "1.8k",
      "9.6k",
      "9.9k",
      "10k",
      "12k",
      "128k",
      "471k",
      "999k",
      "1M",
    ]);
    expect([1_250_000, 12_000_000].map(formatTokens)).toEqual(["1.3M", "12M"]);
  });

  it("explains a failed run in words", () => {
    expect(describeFailure({ reason: "model_error", detail: "boom" })).toBe(
      "The model request failed. boom",
    );
  });
});

describe("headingsOf", () => {
  it("skips a # line inside a fenced code block", () => {
    const text = "# Real\n\n```sh\n# a shell comment\n```\n\n~~~\n## also code\n~~~\n";
    expect(headingsOf([text]).map((heading) => heading.text)).toEqual(["Real"]);
  });

  it("finds a setext heading", () => {
    expect(headingsOf(["Title\n===\n\nSub\n---\n"])).toEqual([
      { level: 1, text: "Title", index: 0 },
      { level: 2, text: "Sub", index: 1 },
    ]);
  });

  it("strips inline markdown from the heading text", () => {
    expect(headingsOf(["## **Bold** `code` [link](https://x.test) \\*esc\\*"])).toEqual([
      { level: 2, text: "Bold code link *esc*", index: 0 },
    ]);
  });

  it("counts a top-level paragraph that is only a short bold run as a heading below h6", () => {
    const text = [
      "Short answer: have the parent decide.",
      "**What already exists** `driver-wake.ts`: a bold lead-in, not a title.",
      "**Why blanket auto-complete is weak**",
      "- **accept**",
      "> **Quoted bold**",
      "**Options:**",
      `**${"Long emphasis ".repeat(8)}**`,
    ].join("\n\n");
    expect(headingsOf([text])).toEqual([
      { level: 7, text: "Why blanket auto-complete is weak", index: 0 },
      { level: 7, text: "Options", index: 1 },
    ]);
  });

  it("numbers headings across text parts in render order, nested ones included", () => {
    const headings = headingsOf(["# One\n\n> ## Quoted", "- ### In a list\n\n# Two"]);
    expect(headings.map(({ text, index }) => [text, index])).toEqual([
      ["One", 0],
      ["Quoted", 1],
      ["In a list", 2],
      ["Two", 3],
    ]);
  });
});

describe("hasOutline", () => {
  it("agrees with outlineOf: a build turn of tool calls lists nothing, a message or final reply does", () => {
    const working = assistantMessage({
      content: [
        { type: "text", text: "Reading the spec." },
        { type: "toolCall", id: "c1", name: "bash", arguments: { command: "ls" } },
      ],
      stopReason: "toolUse",
    });
    const final = assistantMessage({ content: [{ type: "text", text: "Done." }] });
    const cases = [
      [],
      [assistantEntry(1, working)],
      [assistantEntry(1, working), assistantEntry(2, final)],
      [userEntry(1, "Go")],
    ].map((entries) => toRows(itemsOf(entries)));
    expect(cases.map(hasOutline)).toEqual([false, false, true, true]);
    expect(cases.map((rows) => outlineOf(rows).length > 0)).toEqual(cases.map(hasOutline));
  });

  it("lists a build node's final reply, which carries the finish call", () => {
    const finished = assistantMessage({
      content: [
        { type: "text", text: "Filed it as a flake. No code of mine to fix." },
        { type: "toolCall", id: "f1", name: FINISH_TOOL_NAME, arguments: {} },
      ],
      stopReason: "toolUse",
    });
    const rows = toRows(itemsOf([assistantEntry(1, finished)]));
    expect(hasOutline(rows)).toBe(true);
    expect(outlineOf(rows).map((entry) => entry.label)).toEqual([
      "Filed it as a flake. No code of mine to fix.",
    ]);
  });
});

describe("outlineOf", () => {
  const answer = assistantMessage({
    content: [
      { type: "text", text: "Intro line\n\n## Setup\n\ntext" },
      { type: "text", text: "## Result" },
    ],
  });
  const entries = [
    userEntry(1, "# How do I\nset this up?"),
    assistantEntry(2, answer),
    userEntry(3, "", [{ data: "AAAA", mimeType: "image/png" }]),
    assistantEntry(4, call),
  ];

  it("lists user messages and final replies with their row index and headings", () => {
    const outline = outlineOf(toRows(itemsOf(entries)));
    // Row 3 only calls a tool: a step, not a final reply.
    expect(outline.map(({ role, row, label }) => [role, row, label])).toEqual([
      ["user", 0, "How do I set this up?"],
      ["assistant", 1, "Intro line"],
      ["user", 2, "Image"],
    ]);
    expect(outline[1]?.headings.map((heading) => heading.text)).toEqual(["Setup", "Result"]);
  });

  it("shows a reply cut off at the output limit and the retry notice after it, not its tool call", () => {
    const cut = assistantMessage({
      stopReason: "length",
      content: [{ type: "toolCall", id: "p1", name: PROPOSE_THREADS_TOOL_NAME, arguments: {} }],
    });
    const notice = `${OUTPUT_LIMIT_NOTICE} Your propose_threads call was cut off.`;
    const rows = toRows(
      itemsOf([userEntry(1, "plan it"), assistantEntry(2, cut), userEntry(3, notice)]),
    );
    expect(rows[2]).toEqual({
      kind: "notice",
      key: "3",
      notice: "output_limit",
      text: OUTPUT_LIMIT_ROW_TEXT,
    });
    expect(outlineOf(rows).map((entry) => entry.label)).toEqual([
      "plan it",
      OUTPUT_LIMIT_REPLY_TEXT,
    ]);
  });

  it("turns a fork synthesis input into one Fork settled line, not the message text", () => {
    const text =
      "[Fork settled] Every branch of this fork has finished. Their results:\n\n### A: done\n\nOk.";
    const rows = toRows(itemsOf([userEntry(1, "go"), userEntry(2, text)]));
    expect(rows[1]).toMatchObject({
      kind: "synthesis",
      branches: [{ title: "A", outcome: "done", detail: "Ok." }],
      text,
    });
    expect(outlineOf(rows).map((entry) => entry.label)).toEqual(["go", "Fork settled"]);
  });

  it("knows a synthesis by its entry kind, whatever its text starts with", () => {
    const text = "Every branch of this fork has finished.\n\n### A: dropped (slow)";
    const rows = toRows(itemsOf([userEntry(1, "go"), synthesisEntry(2, text, "g1")]));
    expect(rows[1]).toMatchObject({
      kind: "synthesis",
      branches: [{ title: "A", outcome: "dropped", detail: "slow" }],
      text,
    });
  });

  it("puts leading /skill: refs after the words of a user message (F54)", () => {
    const rows = toRows(
      itemsOf([
        userEntry(1, "/skill:tdd /skill:systematic-debugging\nfix the login bug"),
        userEntry(2, "fix it with /skill:tdd"),
        userEntry(3, "/skill:tdd"),
      ]),
    );
    expect(outlineOf(rows).map((entry) => entry.label)).toEqual([
      "fix the login bug /skill:tdd /skill:systematic-debugging",
      "fix it with /skill:tdd",
      "/skill:tdd",
    ]);
  });

  it("lists each turn's final reply, not the progress notes and tool calls before it", () => {
    const step = (id: string, text: string) =>
      assistantMessage({
        content: [
          { type: "text", text },
          { type: "toolCall", id, name: "bash", arguments: { command: "ls" } },
        ],
        stopReason: "toolUse",
      });
    const final = assistantMessage({
      content: [{ type: "text", text: "Fixed the toggle.\n\n## Behaviour\n\n## Checks" }],
    });
    const rows = toRows(
      itemsOf([
        userEntry(1, "fix the toggle"),
        assistantEntry(2, step("c1", "No node_modules. Install.")),
        toolResultEntry(3, { toolCallId: "c1", toolName: "bash", text: "ok" }),
        assistantEntry(4, step("c2", "")),
        toolResultEntry(5, { toolCallId: "c2", toolName: "bash", text: "ok" }),
        assistantEntry(6, final),
      ]),
    );
    expect(outlineItems(outlineOf(rows)).map(({ depth, label }) => [depth, label])).toEqual([
      [0, "fix the toggle"],
      [1, "Fixed the toggle."],
      [2, "Behaviour"],
      [2, "Checks"],
    ]);
  });

  it("leaves out a step that calls tools whatever its stop reason says", () => {
    // Some providers and the dev mock report "stop" on a reply that ends in tool calls.
    const step = assistantMessage({
      content: [
        { type: "text", text: "Reading the config." },
        { type: "toolCall", id: "c1", name: "read", arguments: { path: "a.ts" } },
      ],
      stopReason: "stop",
    });
    const final = assistantMessage({ content: [{ type: "text", text: "Done." }] });
    const rows = toRows(
      itemsOf([userEntry(1, "go"), assistantEntry(2, step), assistantEntry(3, final)]),
    );
    expect(outlineOf(rows).map((entry) => entry.label)).toEqual(["go", "Done."]);
  });

  it("keeps a step that asks the user or proposes threads, labelled by what it asks", () => {
    const ask = assistantMessage({
      content: [
        {
          type: "toolCall",
          id: "a1",
          name: "ask_user",
          arguments: { question: "Which **branch**?" },
        },
      ],
      stopReason: "toolUse",
    });
    const plan = assistantMessage({
      content: [{ type: "toolCall", id: "p1", name: "propose_threads", arguments: {} }],
      stopReason: "toolUse",
    });
    const rows = toRows(
      itemsOf([userEntry(1, "go"), assistantEntry(2, ask), assistantEntry(3, plan)]),
    );
    expect(outlineOf(rows).map((entry) => entry.label)).toEqual([
      "go",
      "Which branch?",
      "Proposed threads",
    ]);
  });

  it("labels a reply with no text by its failure", () => {
    const failed = assistantMessage({ content: [], stopReason: "error", errorMessage: "529" });
    const outline = outlineOf(toRows(itemsOf([userEntry(1, "go"), assistantEntry(2, failed)])));
    expect(outline[1]?.label).toBe("The model request failed");
  });

  it("lexes each finished message once and returns the same headings after", () => {
    const rows = toRows(itemsOf(entries));
    const first = outlineOf(rows);
    const lex = vi.spyOn(Lexer, "lex");
    try {
      const second = outlineOf(rows);
      expect(lex).not.toHaveBeenCalled();
      expect(second[1]?.headings).toBe(first[1]?.headings);
    } finally {
      lex.mockRestore();
    }
  });
});

describe("outlineItems", () => {
  const numbered = assistantMessage({
    content: [
      {
        type: "text",
        text: "Here is where `tasks/q.md` stands.\n\n## 1. What is built\n\n## 2. Open questions\n\n### A. Contract shape\n\n### B. Streaming\n\n## Next step",
      },
    ],
  });
  const titled = assistantMessage({
    content: [{ type: "text", text: "## Recommendation\n\nUse it.\n\n## Risks" }],
  });
  const rows = toRows(
    itemsOf([
      userEntry(1, "Start on the design question"),
      assistantEntry(2, numbered),
      userEntry(3, "And the risks?"),
      assistantEntry(4, titled),
    ]),
  );
  const items = outlineItems(outlineOf(rows));

  it("nests the reply line under the message and its headings by level, numbering kept", () => {
    expect(items.map(({ kind, depth, label }) => [kind, depth, label])).toEqual([
      ["user", 0, "Start on the design question"],
      ["reply", 1, "Here is where tasks/q.md stands."],
      ["heading", 2, "1. What is built"],
      ["heading", 2, "2. Open questions"],
      ["heading", 3, "A. Contract shape"],
      ["heading", 3, "B. Streaming"],
      ["heading", 2, "Next step"],
      ["user", 0, "And the risks?"],
      // The first line is the first heading, so it is listed once, as the reply's line.
      ["reply", 1, "Recommendation"],
      ["heading", 2, "Risks"],
    ]);
  });

  it("nests bold titles one step under the deepest real heading, with no gap in depth", () => {
    const mixed = assistantMessage({
      content: [{ type: "text", text: "Intro\n\n# Plan\n\n**Why**\n\n### Detail\n\n**Risks**" }],
    });
    const bold = assistantMessage({
      content: [
        { type: "text", text: "Short answer.\n\n**Why it is weak**\n\n**Why the parent**" },
      ],
    });
    const depths = outlineItems(
      outlineOf(
        toRows(itemsOf([userEntry(1, "q"), assistantEntry(2, mixed), assistantEntry(3, bold)])),
      ),
    ).map(({ depth, label }) => [depth, label]);
    expect(depths).toEqual([
      [0, "q"],
      [1, "Intro"],
      [2, "Plan"],
      [4, "Why"],
      [3, "Detail"],
      [4, "Risks"],
      [1, "Short answer."],
      [2, "Why it is weak"],
      [2, "Why the parent"],
    ]);
  });

  it("marks the heading whose section is at the top, then the reply line, then the message", () => {
    const active = (topRow: number, headingsAbove: number) =>
      items.find((item) => item.id === activeOutlineItem(items, { topRow, headingsAbove }))?.label;
    expect(active(0, 0)).toBe("Start on the design question");
    expect(active(1, 0)).toBe("Here is where tasks/q.md stands.");
    expect(active(1, 3)).toBe("A. Contract shape");
    expect(active(1, 5)).toBe("Next step");
    expect(active(3, 1)).toBe("Recommendation");
    expect(active(3, 2)).toBe("Risks");
  });
});

describe("inheritedTokens", () => {
  const reply = (id: number, input: number, cacheRead = 0) =>
    assistantEntry(
      id,
      assistantMessage({
        content: [{ type: "text", text: `reply ${id}` }],
        usage: { input, cacheRead, cacheWrite: 100, output: 50 },
      }),
    );
  const items = itemsOf([
    userEntry(1, "q1"),
    reply(2, 1_000),
    userEntry(3, "q2"),
    reply(4, 2_000, 60_000),
    userEntry(5, "q3"),
  ]);

  it("counts the context of the latest reply: input, cache and output", () => {
    expect(inheritedTokens(items, undefined)).toBe(2_000 + 60_000 + 100 + 50);
  });

  it("stops at the anchor", () => {
    expect(inheritedTokens(items, "3")).toBe(1_000 + 100 + 50);
    expect(inheritedTokens(items, "2")).toBe(1_000 + 100 + 50);
  });

  it("is undefined with no reply before the anchor, or an anchor not loaded", () => {
    expect(inheritedTokens(items, "1")).toBeUndefined();
    expect(inheritedTokens(items, "99")).toBeUndefined();
    expect(inheritedTokens(itemsOf([userEntry(1, "q1")]), undefined)).toBeUndefined();
  });
});
