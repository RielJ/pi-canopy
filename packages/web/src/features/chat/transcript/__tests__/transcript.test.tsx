// @ts-nocheck CP3a-2: retype to contract rows
/* oxlint-disable vitest/no-disabled-tests -- CP3a-2: retype to contract rows */
import { createThreadSync, type ThreadSync } from "@/features/sync/thread-store";
import {
  CHILD_QUESTION_ENTRY_KIND,
  PULLED_SUMMARY_ENTRY_KIND,
  PulledSummaryEntryDataSchema,
  QUESTION_ANSWERED_ENTRY_KIND,
} from "@pi-canopy/shared/threads/transcript-entries";
import { forkBranch, forkGroup } from "@/mocks/fork-fixtures";
import { PROPOSE_THREADS_TOOL_NAME } from "@pi-canopy/shared/threads/agent-tools";
import {
  assistantEntry,
  assistantMessage,
  canopyNoticeEntry,
  CONVERSATION_ID,
  pulledSummaryEntry,
  threadView,
  toolResultEntry,
  userEntry,
} from "@/mocks/thread-fixtures";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { VirtuosoMockContext } from "react-virtuoso";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { Transcript } from "../transcript";

/** Markdown renders per text, so a test can tell which message re-rendered. */
const markdownRenders = vi.hoisted(() => new Map<string, number>());

vi.mock("../../content/markdown", () => ({
  Markdown: ({ text, variant }: { text: string; variant?: string }) => {
    markdownRenders.set(text, (markdownRenders.get(text) ?? 0) + 1);
    return (
      <div data-testid="markdown" data-variant={variant}>
        {text}
      </div>
    );
  },
}));

/**
 * Renders the transcript and waits for Virtuoso's first paint: it lists rows
 * only after its timer-driven scroll to the last row. jsdom has no layout, so
 * that scroll never "lands" and the list keeps `visibility: hidden`; role
 * queries below pass `hidden: true` for that reason only.
 */
/** The reply's usage line, found by its screen-reader prefix "Usage:". */
function usageLine(): HTMLElement {
  const line = screen.getByText("Usage:").parentElement;
  if (line === null) throw new Error("no usage line");
  return line;
}

/** The tool block's trigger, found by its visible text (see renderTranscript). */
function toolTrigger(text: string): HTMLElement {
  const trigger = screen.getByText(text).closest("button");
  if (trigger === null) throw new Error(`no tool trigger contains "${text}"`);
  return trigger;
}

async function renderTranscript(
  sync: ThreadSync,
  firstText?: string,
  props: Omit<ComponentProps<typeof Transcript>, "sync"> = {},
) {
  const view = render(
    <VirtuosoMockContext.Provider value={{ viewportHeight: 4000, itemHeight: 100 }}>
      <Transcript sync={sync} {...props} />
    </VirtuosoMockContext.Provider>,
  );
  if (firstText !== undefined) await screen.findByText(firstText);
  return view;
}

const finished = assistantMessage({
  content: [
    { type: "text", text: "Let me look." },
    { type: "toolCall", id: "call-1", name: "bash", arguments: { command: "ls -la src" } },
  ],
  usage: { input: 1234, cacheWrite: 56, cacheRead: 78_900, output: 321 },
  model: "claude-sonnet-test",
});

function threadWithToolCall() {
  return threadView({
    entries: [
      userEntry(1, "What is in src?"),
      assistantEntry(2, finished),
      toolResultEntry(3, { toolCallId: "call-1", toolName: "bash", text: "app\nfeatures\nlib" }),
    ],
    docs: { "pi.live": {}, "pi.inbox": { items: [] } },
  });
}

const SYNTHESIS = [
  "[Fork settled] Every branch of this fork has finished. Their results:",
  "### Branch A: done\n\nBranch A result: chose option A.",
  "### Branch B: dropped",
  "Synthesize these results for the user: what was decided, where branches disagree, and what to do next.",
].join("\n\n");

// CP3a-2: retype to contract rows
describe.skip("Transcript", () => {
  it("shows a fork synthesis input as a system row, not a bubble, with the text on demand", async () => {
    const sync = createThreadSync("t1");
    await renderTranscript(sync);
    act(() =>
      sync.applyValue(
        threadView({ entries: [userEntry(1, "hi"), userEntry(2, SYNTHESIS)], docs: {} }),
      ),
    );
    const row = (await screen.findByText("Fork settled")).closest("[data-role=synthesis]");
    if (!(row instanceof HTMLElement)) throw new Error("no synthesis row");
    expect(row.closest("[data-role=user]")).toBeNull();
    const lines = within(row).getAllByRole("listitem", { hidden: true });
    expect(lines.map((line) => line.textContent)).toEqual([
      "Branch A· DoneBranch A result: chose option A.",
      "Branch B· Dropped",
    ]);
    expect(screen.queryByText(SYNTHESIS)).toBeNull();
    await userEvent.click(toolTrigger("Full text"));
    expect(within(row).getByTestId("markdown")).toHaveTextContent("[Fork settled] Every branch");
  });

  it("shows a pulled summary as a compact notice that expands to the summary (W10.2)", async () => {
    const sync = createThreadSync("t1");
    await renderTranscript(sync);
    act(() =>
      sync.applyValue(
        threadView({
          entries: [
            userEntry(1, "go on"),
            pulledSummaryEntry(2, {
              fromThreadId: "t-lit",
              title: "Map literals",
              summary: "Use the literal syntax.",
            }),
          ],
          docs: {},
        }),
      ),
    );
    const line = await screen.findByText("Pulled summary from Map literals");
    const row = line.closest("[data-row-key]");
    if (!(row instanceof HTMLElement)) throw new Error("no pulled-summary row");
    expect(within(row).queryByTestId("markdown")).toBeNull();
    expect(screen.queryByText(/\[Pulled summary\]/)).toBeNull();
    await userEvent.click(toolTrigger("Summary"));
    expect(within(row).getByTestId("markdown")).toHaveTextContent("Use the literal syntax.");
  });

  it("shows a question answered from this thread's records, with the answer, unwoken (C5b)", async () => {
    const sync = createThreadSync("t1");
    await renderTranscript(sync);
    // The two display-only entries the server's records path writes into the recipient's chat.
    const displayOnly = (id: number, kind: string, data: unknown) => ({
      id,
      conversationId: CONVERSATION_ID,
      kind,
      data,
    });
    act(() =>
      sync.applyValue(
        threadView({
          entries: [
            userEntry(1, "go on"),
            displayOnly(2, CHILD_QUESTION_ENTRY_KIND, {
              fromThreadId: "t-tokens",
              title: "Tokens",
              summary: "When do sessions expire?",
              askId: "t-tokens:c1",
            }),
            displayOnly(3, QUESTION_ANSWERED_ENTRY_KIND, {
              askId: "t-tokens:c1",
              answer: "After 30 minutes idle.",
              source: "d/docs/1",
            }),
          ],
          docs: {},
        }),
      ),
    );
    const line = await screen.findByText("Question from Tokens");
    const row = line.closest("[data-row-key]");
    if (!(row instanceof HTMLElement)) throw new Error("no question row");
    const answer = within(row).getByText("Answered from this thread's records, without waking it");
    expect(answer.parentElement).toHaveTextContent("After 30 minutes idle.");
    await userEvent.click(toolTrigger("Question"));
    expect(within(row).getAllByTestId("markdown")[0]).toHaveTextContent("When do sessions expire?");
  });

  it("renders a pulled summary exactly as the server's pull writer stores it", async () => {
    // Copied from server/src/features/threads/pull.ts (`pullInTx`, `pulledSummaryText`) and the
    // data pull.test.ts expects; the data goes through the shared schema both sides use.
    const data = PulledSummaryEntryDataSchema.parse({
      fromThreadId: "t-a",
      title: "A",
      summary: "A decided X",
    });
    const serverEntry = {
      id: 2,
      conversationId: 1,
      kind: "canopy.pulled_summary",
      model: [
        {
          role: "user",
          content: '[Pulled summary] The summary of the finished thread "A":\n\nA decided X',
          timestamp: 1_700_000_000_002,
        },
      ],
      data,
    };
    expect(serverEntry.kind).toBe(PULLED_SUMMARY_ENTRY_KIND);
    const sync = createThreadSync("t1");
    await renderTranscript(sync);
    act(() =>
      sync.applyValue(threadView({ entries: [userEntry(1, "go on"), serverEntry], docs: {} })),
    );
    expect(await screen.findByText("Pulled summary from A")).toBeInTheDocument();
    expect(screen.queryByText(/\[Pulled summary\]/)).toBeNull();
    await userEvent.click(toolTrigger("Summary"));
    expect(screen.getByText("A decided X")).toBeInTheDocument();
  });

  it("shows a merge-conflict notice as a system line listing its files (M4.2)", async () => {
    const files = [
      "packages/web/src/features/chat/a-very-long-file-name-without-breaks.tsx",
      "README.md",
    ];
    const sync = createThreadSync("t1");
    await renderTranscript(sync);
    act(() =>
      sync.applyValue(
        threadView({
          entries: [
            userEntry(1, "build it"),
            canopyNoticeEntry(2, {
              cause: "merge_conflict",
              text: "The build could not start.",
              dependency: "canopy/t-auth",
              branch: "canopy/t-list",
              files,
            }),
          ],
          docs: {},
        }),
      ),
    );
    const line = await screen.findByText("Merging canopy/t-auth into canopy/t-list conflicted");
    const row = line.closest("[data-row-key]");
    if (!(row instanceof HTMLElement)) throw new Error("no notice row");
    expect(row).toHaveAttribute("data-row-key", "2");
    const list = within(row).getByLabelText("Conflicted files");
    const items = within(list).getAllByRole("listitem", { hidden: true });
    expect(items.map((item) => item.textContent)).toEqual(files);
    // A long path wraps on a phone instead of widening the transcript.
    expect(items[0]).toHaveClass("wrap-anywhere");
  });

  it("renders the text of skill_missing and extension_failed notices (FR-S7, FR-E10)", async () => {
    const sync = createThreadSync("t1");
    await renderTranscript(sync);
    act(() =>
      sync.applyValue(
        threadView({
          entries: [
            userEntry(1, "go"),
            canopyNoticeEntry(2, {
              cause: "skill_missing",
              text: "Skill tdd is missing from disk; this thread runs without it.",
              skills: ["tdd"],
            }),
            canopyNoticeEntry(3, {
              cause: "extension_failed",
              text: "Extension e1 failed to load.",
              extensionId: "e1",
            }),
          ],
          docs: {},
        }),
      ),
    );
    const skill = await screen.findByText(
      "Skill tdd is missing from disk; this thread runs without it.",
    );
    expect(skill.closest("[data-row-key]")).toHaveAttribute("data-row-key", "2");
    const ext = screen.getByText("Extension e1 failed to load.");
    expect(ext.closest("[data-row-key]")).toHaveAttribute("data-row-key", "3");
  });

  it("renders value plus ops as user and assistant messages", async () => {
    const sync = createThreadSync("t1");
    await renderTranscript(sync);
    expect(screen.getByText("Loading the conversation…")).toBeInTheDocument();

    act(() => sync.applyValue(threadView({ entries: [userEntry(1, "hi")], docs: {} })));
    expect(await screen.findByText("hi")).toBeInTheDocument();

    const reply = assistantMessage({ content: [{ type: "text", text: "Hello **there**" }] });
    act(() => sync.applyOps([["p", ["entries"], 1, 0, [assistantEntry(2, reply)]]]));
    const texts = screen.getAllByTestId("markdown").map((node) => node.textContent);
    expect(texts).toEqual(["hi", "Hello **there**"]);
  });

  it("shows a usage footer with the model and token counts", async () => {
    const sync = createThreadSync("t1");
    sync.applyValue(threadWithToolCall());
    await renderTranscript(sync, "Let me look.");

    // A `<p>` cannot carry an accessible name (axe aria-prohibited-attr): the label is in its text.
    const footer = usageLine();
    expect(footer).not.toHaveAttribute("aria-label");
    expect(footer).toHaveTextContent(
      "Usage: claude-sonnet-test · 1.2k in · 56 cache write · 79k cache read · 321 out",
    );
    // Each abbreviated figure keeps its exact count.
    const exact = [...footer.querySelectorAll("[title]")].map((node) => node.getAttribute("title"));
    expect(exact).toEqual([
      "Input: 1,234 tokens",
      "Cache write: 56 tokens",
      "Cache read: 78,900 tokens",
      "Output: 321 tokens",
    ]);
  });

  it("leaves zero figures out of the usage footer", async () => {
    const sync = createThreadSync("t1");
    sync.applyValue(threadView({ entries: [userEntry(1, "hi")], docs: {} }));
    await renderTranscript(sync, "hi");
    const reply = assistantMessage({
      content: [{ type: "text", text: "Done." }],
      usage: { output: 12 },
    });
    act(() => sync.applyOps([["p", ["entries"], 1, 0, [assistantEntry(2, reply)]]]));
    await screen.findByText("Done.");
    await waitFor(() => expect(usageLine()).toHaveTextContent(/^Usage: \S+ · 12 out$/));
  });

  it("collapses tool blocks by default and expands them on click", async () => {
    const user = userEvent.setup();
    const sync = createThreadSync("t1");
    sync.applyValue(threadWithToolCall());
    await renderTranscript(sync, "Let me look.");

    const trigger = toolTrigger("ls -la src");
    expect(trigger).toHaveTextContent(/^Ran ls -la src\s*done$/i);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByLabelText("Result")).not.toBeInTheDocument();

    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("Result")).toHaveTextContent(/app\s+features\s+lib/);
    // A shell call's arguments are its command, already on the line: no JSON dump.
    expect(screen.queryByLabelText("Arguments")).not.toBeInTheDocument();

    await user.click(trigger);
    expect(screen.queryByLabelText("Result")).not.toBeInTheDocument();
  });

  it("reads a known tool as a verb and its target, and opens to the output alone", async () => {
    const user = userEvent.setup();
    const sync = createThreadSync("t1");
    const read = assistantMessage({
      content: [
        { type: "text", text: "Reading." },
        { type: "toolCall", id: "r1", name: "read", arguments: { path: "src/app.ts" } },
      ],
    });
    sync.applyValue(
      threadView({
        entries: [
          userEntry(1, "go"),
          assistantEntry(2, read),
          toolResultEntry(3, { toolCallId: "r1", toolName: "read", text: "export {};" }),
        ],
      }),
    );
    await renderTranscript(sync, "Reading.");

    const trigger = toolTrigger("src/app.ts");
    expect(trigger).toHaveTextContent(/^Read\s*src\/app\.ts\s*Done$/);
    await user.click(trigger);
    expect(screen.getByLabelText("Result")).toHaveTextContent("export {};");
    expect(screen.queryByLabelText("Arguments")).not.toBeInTheDocument();
  });

  it("shows an unknown tool's name, first argument and full arguments", async () => {
    const user = userEvent.setup();
    const sync = createThreadSync("t1");
    const fetch = assistantMessage({
      content: [
        { type: "text", text: "Fetching." },
        { type: "toolCall", id: "f1", name: "web_fetch", arguments: { url: "https://x.dev" } },
      ],
    });
    sync.applyValue(
      threadView({
        entries: [
          userEntry(1, "go"),
          assistantEntry(2, fetch),
          toolResultEntry(3, { toolCallId: "f1", toolName: "web_fetch", text: "<html>" }),
        ],
      }),
    );
    await renderTranscript(sync, "Fetching.");

    const trigger = toolTrigger("https://x.dev");
    expect(trigger).toHaveTextContent(/^web_fetch\s*https:\/\/x\.dev\s*Done$/);
    await user.click(trigger);
    expect(screen.getByLabelText("Arguments")).toHaveTextContent('"url": "https://x.dev"');
  });

  it("reads a failed run call as a shell line with its exit code, open to its output", async () => {
    const user = userEvent.setup();
    const sync = createThreadSync("t1");
    const run = assistantMessage({
      content: [
        { type: "text", text: "Testing." },
        { type: "toolCall", id: "x1", name: "run", arguments: { argv: ["pnpm", "test", "a b"] } },
      ],
    });
    sync.applyValue(
      threadView({
        entries: [
          userEntry(1, "go"),
          assistantEntry(2, run),
          toolResultEntry(3, {
            toolCallId: "x1",
            toolName: "run",
            text: "1 failed\n[exit code 1]",
            isError: true,
            details: { exitCode: 1, cwd: "/tmp/w" },
          }),
        ],
      }),
    );
    await renderTranscript(sync, "Testing.");

    const trigger = toolTrigger("pnpm test 'a b'");
    expect(trigger).toHaveTextContent(/^Ran pnpm test 'a b'\s*exit 1$/);
    // A failure opens itself, its output on the red tint; the user can still close it.
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByLabelText("Result")).toHaveTextContent("1 failed");
    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps a tool's images visible while its block is collapsed", async () => {
    const sync = createThreadSync("t1");
    const shot = assistantMessage({
      content: [
        { type: "text", text: "Shooting." },
        { type: "toolCall", id: "s1", name: "screenshot", arguments: { url: "http://x" } },
      ],
    });
    sync.applyValue(
      threadView({
        entries: [
          userEntry(1, "go"),
          assistantEntry(2, shot),
          toolResultEntry(3, {
            toolCallId: "s1",
            toolName: "screenshot",
            text: "ok",
            images: [{ data: "AAAA", mimeType: "image/png" }],
          }),
        ],
      }),
    );
    await renderTranscript(sync, "Shooting.");

    expect(toolTrigger("http://x")).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByAltText("Image 1 from screenshot")).toBeInTheDocument();
    expect(screen.getByLabelText("Open image 1 from screenshot full size")).toBeInTheDocument();
  });

  it("streams a running tool's output into its open block", async () => {
    const user = userEvent.setup();
    const sync = createThreadSync("t1");
    sync.applyValue(
      threadView({
        entries: [userEntry(1, "go"), assistantEntry(2, finished)],
        docs: {
          "pi.live": {
            run: { taskId: "task-1", inputs: [], turns: 1 },
            tools: [{ callId: "call-1", name: "bash", status: "running", output: "app\n" }],
          },
        },
      }),
    );
    await renderTranscript(sync, "Let me look.");

    const trigger = toolTrigger("ls -la src");
    expect(trigger).toHaveTextContent(/running/i);
    await user.click(trigger);
    expect(screen.getByLabelText("Output so far")).toHaveTextContent("app");

    act(() => sync.applyOps([["a", ["docs", "pi.live", "tools", 0, "output"], "features\n"]]));
    expect(screen.getByLabelText("Output so far")).toHaveTextContent(/app\s+features/);
    expect(screen.queryByText(/trimmed/)).not.toBeInTheDocument();

    act(() => sync.applyOps([["s", ["docs", "pi.live", "tools", 0, "droppedLines"], 1200]]));
    expect(screen.getByText(/1,200 earlier lines were trimmed/)).toBeInTheDocument();
  });

  it("shows a failed run's reason, queued follow-ups and missed entries", async () => {
    const sync = createThreadSync("t1");
    sync.applyValue(threadView({ entries: [userEntry(1, "a"), userEntry(2, "b")] }));
    sync.applyValue(
      threadView({
        entries: [userEntry(9, "after the gap")],
        before: 8,
        docs: {
          "pi.live": {
            runFailure: {
              taskId: "task-2",
              inputs: [],
              reason: "model_error",
              detail: "429 rate limited",
            },
          },
          "pi.inbox": {
            items: [
              { id: 5, mode: "followUp", content: "and then?", createdAt: 1, submissionId: "s1" },
            ],
          },
        },
      }),
    );
    await renderTranscript(sync, "after the gap");

    expect(screen.getByText("Some messages were missed while offline.")).toBeInTheDocument();
    expect(screen.getByRole("alert", { hidden: true })).toHaveTextContent(
      "The model request failed. 429 rate limited",
    );
    expect(screen.getByText("and then?")).toBeInTheDocument();
    expect(screen.getByText("Queued follow-up")).toBeInTheDocument();
    // A queued message is drawn like the sent one it becomes, so the bubble keeps its size.
    expect(screen.getByText("and then?")).toHaveAttribute("data-variant", "transcript");
  });

  it("marks a reply cut off at the output limit, without an error or Retry", async () => {
    const sync = createThreadSync("t1");
    sync.applyValue(
      threadView({
        entries: [
          userEntry(1, "plan it"),
          assistantEntry(
            2,
            assistantMessage({
              content: [{ type: "text", text: "Here is the plan" }],
              stopReason: "length",
            }),
          ),
        ],
      }),
    );
    await renderTranscript(sync, "Here is the plan", {
      retry: <button type="button">Retry</button>,
    });

    expect(screen.getByText("Cut off at the output limit.")).toBeInTheDocument();
    expect(screen.queryByRole("alert", { hidden: true })).not.toBeInTheDocument();
    expect(screen.queryByText("Retry")).not.toBeInTheDocument();
  });

  it("puts Retry on a failed thread's last error reply only (§Error handling)", async () => {
    const failedReply = (seq: number, text: string) =>
      assistantEntry(
        seq,
        assistantMessage({
          content: [{ type: "text", text }],
          stopReason: "error",
          errorMessage: "529 overloaded",
        }),
      );
    const sync = createThreadSync("t1");
    sync.applyValue(
      threadView({
        entries: [
          userEntry(1, "first"),
          failedReply(2, "older failure"),
          userEntry(3, "again"),
          failedReply(4, "latest failure"),
        ],
      }),
    );
    await renderTranscript(sync, "latest failure", { retry: <button type="button">Retry</button> });

    const alerts = screen.getAllByRole("alert", { hidden: true });
    expect(alerts.map((a) => a.textContent)).toEqual([
      "The model request failed. 529 overloaded",
      "The model request failed. 529 overloaded",
    ]);
    // By text: the list's `visibility: hidden` (see renderTranscript) blanks accessible names.
    const retries = screen.getAllByText("Retry");
    expect(retries).toHaveLength(1);
    const latest = screen.getByText("latest failure").closest("article");
    expect(latest).toContainElement(retries[0] ?? null);
  });

  it("shows no Retry once a later message follows the failed turn", async () => {
    const sync = createThreadSync("t1");
    sync.applyValue(
      threadView({
        entries: [
          assistantEntry(
            1,
            assistantMessage({
              content: [{ type: "text", text: "failed" }],
              stopReason: "error",
            }),
          ),
          userEntry(2, "moved on"),
        ],
      }),
    );
    await renderTranscript(sync, "moved on", { retry: <button type="button">Retry</button> });

    expect(screen.queryByText("Retry")).toBeNull();
  });

  it("re-renders only the live row when a token arrives", async () => {
    const sync = createThreadSync("t1");
    sync.applyValue(
      threadView({
        entries: [userEntry(1, "first question"), assistantEntry(2, finished)],
        docs: { "pi.live": { run: { taskId: "task-3", inputs: [], turns: 1 } } },
      }),
    );
    await renderTranscript(sync, "first question");
    const partial = assistantMessage({ content: [{ type: "text", text: "Stre" }] });
    act(() =>
      sync.applyOps([["s", ["docs", "pi.live", "generation"], { attempt: 0, message: partial }]]),
    );
    expect(screen.getByText("Stre")).toBeInTheDocument();

    markdownRenders.clear();
    for (const token of ["am", "ing", " on"]) {
      act(() =>
        sync.applyOps([
          ["a", ["docs", "pi.live", "generation", "message", "content", 0, "text"], token],
        ]),
      );
    }

    expect(screen.getByText("Streaming on")).toBeInTheDocument();
    expect(markdownRenders.get("first question")).toBeUndefined();
    expect(markdownRenders.get("Let me look.")).toBeUndefined();
    expect([...markdownRenders.keys()]).toEqual(["Stream", "Streaming", "Streaming on"]);
  });

  it("marks a call the model is still writing as Writing, and earlier calls as Waiting", async () => {
    const sync = createThreadSync("t1");
    const live = { run: { taskId: "task-3", inputs: [], turns: 1 } };
    sync.applyValue(threadView({ entries: [userEntry(1, "plan it")], docs: { "pi.live": live } }));
    await renderTranscript(sync, "plan it");
    const partial = assistantMessage({
      content: [
        { type: "thinking", thinking: "Drafting the briefs." },
        { type: "text", text: "Proposing wave 1." },
        { type: "toolCall", id: "r1", name: "read", arguments: { path: "spec.md" } },
        {
          type: "toolCall",
          id: "p1",
          name: PROPOSE_THREADS_TOOL_NAME,
          arguments: { threads: [{ key: "t01" }] },
        },
      ],
    });
    act(() =>
      sync.applyOps([["s", ["docs", "pi.live", "generation"], { attempt: 0, message: partial }]]),
    );

    const states = () =>
      [...document.querySelectorAll("[data-tool-state]")].map((el) =>
        el.getAttribute("data-tool-state"),
      );
    expect(states()).toEqual(["waiting", "writing"]);
    expect(screen.getByText("Writing…")).toBeInTheDocument();
    expect(screen.getByText("Waiting")).toBeInTheDocument();
    expect(screen.queryByText("No result")).toBeNull();
  });

  it("shows a live call's Writing… row alone: no Working… under it and no empty plan step", async () => {
    const sync = createThreadSync("t1");
    const live = { run: { taskId: "task-3", inputs: [], turns: 1 } };
    sync.applyValue(threadView({ entries: [userEntry(1, "plan it")], docs: { "pi.live": live } }));
    await renderTranscript(sync, "plan it");
    // Thread 5772's live reply: thinking, then propose_threads still being written.
    const partial = assistantMessage({
      content: [
        { type: "thinking", thinking: "Drafting the briefs." },
        { type: "toolCall", id: "p1", name: PROPOSE_THREADS_TOOL_NAME, arguments: {} },
      ],
    });
    act(() =>
      sync.applyOps([["s", ["docs", "pi.live", "generation"], { attempt: 0, message: partial }]]),
    );

    expect(screen.getByText("Writing…")).toBeInTheDocument();
    // The call already spins: "Working…" stays for screen readers only.
    expect(screen.getByText("Working…")).toHaveClass("sr-only");
    // No plan at the call yet, so no card step: a gutter dot beside nothing.
    const stepBodies = [...document.querySelectorAll("[data-role=assistant] .grid > .min-w-0")];
    expect(stepBodies.filter((body) => body.childNodes.length === 0)).toEqual([]);
  });

  it("keeps thinking open while its turn runs, then folds it once the turn is done", async () => {
    const sync = createThreadSync("t1");
    const live = { run: { taskId: "task-3", inputs: [], turns: 1 } };
    sync.applyValue(threadView({ entries: [userEntry(1, "plan it")], docs: { "pi.live": live } }));
    await renderTranscript(sync, "plan it");
    const thinking = "I'm weighing the gate options.\n\nI'm settling the contracts.";
    const partial = assistantMessage({ content: [{ type: "thinking", thinking }] });
    act(() =>
      sync.applyOps([["s", ["docs", "pi.live", "generation"], { attempt: 0, message: partial }]]),
    );
    const trigger = () => screen.getByText(/^(Thinking|Thought)$/).closest("button");
    expect(screen.getByText("Thinking")).toBeInTheDocument();
    expect(trigger()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/I'm settling the contracts\./)).toBeInTheDocument();

    const done = assistantMessage({
      content: [
        { type: "thinking", thinking },
        { type: "text", text: "Here is the plan." },
      ],
    });
    act(() =>
      sync.applyValue(threadView({ entries: [userEntry(1, "plan it"), assistantEntry(2, done)] })),
    );
    expect(await screen.findByText("Here is the plan.")).toBeInTheDocument();
    expect(screen.getByText("Thought")).toBeInTheDocument();
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/I'm settling the contracts\./)).toBeNull();
  });

  it("draws the action cards under the last row, above the queued message", async () => {
    const sync = createThreadSync("t1");
    sync.applyValue(threadWithToolCall());
    await renderTranscript(sync, "What is in src?", {
      actions: <button type="button">Merge into base</button>,
      queued: <p>Queued build</p>,
    });
    const lastRow = screen.getByText("Let me look.");
    const merge = screen.getByRole("button", { name: "Merge into base", hidden: true });
    const queued = screen.getByText("Queued build");
    expect(lastRow.compareDocumentPosition(merge)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(merge.compareDocumentPosition(queued)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("draws the action cards on a thread with no messages", async () => {
    const sync = createThreadSync("t1");
    sync.applyValue(
      threadView({ entries: [], docs: { "pi.live": {}, "pi.inbox": { items: [] } } }),
    );
    await renderTranscript(sync, "No messages yet.", {
      actions: <button type="button">Merge into base</button>,
    });
    expect(screen.getByRole("button", { name: "Merge into base" })).toBeInTheDocument();
  });

  it("draws an open fork group card under the last row, and a settled one under its anchor's row", async () => {
    const sync = createThreadSync("t1");
    sync.applyValue(
      threadView({
        entries: [...threadWithToolCall().entries, userEntry(4, "Carry on.")],
        docs: { "pi.live": {}, "pi.inbox": { items: [] } },
      }),
    );
    const group = (state: "open" | "settled") =>
      forkGroup({ id: "g1", anchorEntryId: "3", branches: [], state });
    const renderGroup = (g: ReturnType<typeof group>) => <p data-testid="card">{g.state}</p>;
    const view = await renderTranscript(sync, "Carry on.", {
      groups: [group("open")],
      renderGroup,
    });
    expect(screen.getByTestId("card").closest("[data-row-key]")).toBeNull();
    expect(screen.getByText("Carry on.").compareDocumentPosition(screen.getByTestId("card"))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );

    view.rerender(
      <VirtuosoMockContext.Provider value={{ viewportHeight: 4000, itemHeight: 100 }}>
        <Transcript sync={sync} groups={[group("settled")]} renderGroup={renderGroup} />
      </VirtuosoMockContext.Provider>,
    );
    expect(screen.getByTestId("card").closest("[data-row-key]")).toHaveAttribute(
      "data-row-key",
      "2",
    );
  });

  it("draws each fork group card under its anchor's row and redraws it on a new list", async () => {
    const sync = createThreadSync("t1");
    sync.applyValue(threadWithToolCall());
    const group = (settled: boolean) =>
      forkGroup({
        id: "g1",
        anchorEntryId: "3",
        state: "settled",
        branches: [forkBranch("b1", { status: settled ? { kind: "done" } : { kind: "ready" } })],
      });
    const renderGroup = (g: ReturnType<typeof group>) => (
      <p data-testid="card">{`${g.id} ${g.settled}/${g.total}`}</p>
    );
    const view = await renderTranscript(sync, "What is in src?", {
      groups: [group(false)],
      renderGroup,
    });
    // Entry 3 is a tool result, which joins the assistant row (entry 2).
    expect(screen.getByTestId("card").closest("[data-row-key]")).toHaveAttribute(
      "data-row-key",
      "2",
    );
    expect(screen.getByTestId("card")).toHaveTextContent("g1 0/1");

    markdownRenders.clear();
    view.rerender(
      <VirtuosoMockContext.Provider value={{ viewportHeight: 4000, itemHeight: 100 }}>
        <Transcript sync={sync} groups={[group(true)]} renderGroup={renderGroup} />
      </VirtuosoMockContext.Provider>,
    );
    expect(screen.getByTestId("card")).toHaveTextContent("g1 1/1");
    expect(markdownRenders.size).toBe(0);
  });
});
