import { createThreadSync, type ThreadSync } from "@/features/sync/thread-store";
import { forkBranch, forkGroup } from "@/mocks/fork-fixtures";
import {
  failureRow,
  finishedCall,
  gapRow,
  idleComposer,
  liveRow,
  noticeRow,
  pulledRow,
  queuedRow,
  synthesisRow,
  textPart,
  thinkingPart,
  toolCall,
} from "@/mocks/row-builder";
import {
  assistantEntry,
  snapshotMessage,
  threadView,
  userEntry,
  type ThreadView,
} from "@/mocks/thread-fixtures";
import { PROPOSE_THREADS_TOOL_NAME } from "@pi-canopy/shared/canopy-tools/threads-tools";
import type { ThreadLink } from "@/features/thread-links/thread-link";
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

vi.mock("@/features/panes/pane", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/panes/pane")>()),
  useSessionRootId: () => "r1",
}));

vi.mock("@/features/thread-links/thread-link", () => ({
  ThreadLink: ({ target, children }: ComponentProps<typeof ThreadLink>) => (
    <a href={target.kind === "route" ? `/r/${target.rootId}/t/${target.threadId}` : target.shortId}>
      {children}
    </a>
  ),
}));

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

/** A thread that has loaded `view`. */
function loaded(view: ThreadView): ThreadSync {
  const sync = createThreadSync("t1");
  sync.applySnapshot(snapshotMessage("t1", view));
  return sync;
}

/** Replaces the thread's rows and composer, as a fresh snapshot does. */
function reload(sync: ThreadSync, view: ThreadView) {
  sync.applySnapshot(snapshotMessage("t1", view));
}

/**
 * Renders the transcript and waits for Virtuoso's first paint: it lists rows
 * only after its timer-driven scroll to the last row. jsdom has no layout, so
 * that scroll never "lands" and the list keeps `visibility: hidden`; role
 * queries below pass `hidden: true` for that reason only.
 */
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

const LS_CALL = toolCall({ id: "call-1", name: "bash", args: { command: "ls -la src" } });

/** A reply that ran `ls -la src` and ended its turn. */
function finishedReply(seq: number) {
  return assistantEntry(seq, {
    parts: [textPart("Let me look."), finishedCall(LS_CALL, { text: "app\nfeatures\nlib" })],
    turnEnd: true,
    usage: {
      model: "claude-sonnet-test",
      input: 1234,
      cacheWrite: 56,
      cacheRead: 78_900,
      output: 321,
    },
  });
}

function threadWithToolCall() {
  return threadView({ entries: [userEntry(1, "What is in src?"), finishedReply(2)] });
}

const SYNTHESIS = [
  "[Fork settled] Every branch of this fork has finished. Their results:",
  "### Branch A: done\n\nBranch A result: chose option A.",
  "### Branch B: dropped",
  "Synthesize these results for the user: what was decided, where branches disagree, and what to do next.",
].join("\n\n");

/** A run in flight: the composer reports it, and the live row holds the reply so far. */
function running(entries: Parameters<typeof threadView>[0]["entries"]) {
  return threadView({ entries, composer: idleComposer({ running: true }) });
}

describe("Transcript", () => {
  it("shows a fork synthesis row as a system row, not a bubble, with the text on demand", async () => {
    const sync = createThreadSync("t1");
    await renderTranscript(sync);
    act(() =>
      reload(
        sync,
        threadView({
          entries: [
            userEntry(1, "hi"),
            synthesisRow({
              seq: 2,
              text: SYNTHESIS,
              branches: [
                {
                  threadId: "t-a",
                  title: "Branch A",
                  outcome: "done",
                  summary: "Branch A result: chose option A.",
                },
                { threadId: "t-b", title: "Branch B", outcome: "dropped", summary: "" },
              ],
            }),
          ],
        }),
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
      reload(
        sync,
        threadView({
          entries: [
            userEntry(1, "go on"),
            pulledRow({
              seq: 2,
              via: "pull",
              fromThreadId: "t-lit",
              title: "Map literals",
              summary: "Use the literal syntax.",
            }),
          ],
        }),
      ),
    );
    const line = await screen.findByText("Map literals");
    expect(line).toHaveAttribute("href", "/r/r1/t/t-lit");
    expect(line.parentElement).toHaveTextContent("Pulled summary from Map literals");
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
    act(() =>
      reload(
        sync,
        threadView({
          entries: [
            userEntry(1, "go on"),
            pulledRow({
              seq: 2,
              via: "question",
              fromThreadId: "t-tokens",
              title: "Tokens",
              summary: "When do sessions expire?",
              answer: { text: "After 30 minutes idle.", from: "records" },
            }),
          ],
        }),
      ),
    );
    const line = await screen.findByText("Tokens");
    expect(line.parentElement).toHaveTextContent("Question from Tokens");
    const row = line.closest("[data-row-key]");
    if (!(row instanceof HTMLElement)) throw new Error("no question row");
    const answer = within(row).getByText("Answered from this thread's records, without waking it");
    expect(answer.parentElement).toHaveTextContent("After 30 minutes idle.");
    await userEvent.click(toolTrigger("Question"));
    expect(within(row).getAllByTestId("markdown")[0]).toHaveTextContent("When do sessions expire?");
  });

  it("shows a merge-conflict notice as a system line listing its files (M4.2)", async () => {
    const files = [
      "packages/web/src/features/chat/a-very-long-file-name-without-breaks.tsx",
      "README.md",
    ];
    const sync = createThreadSync("t1");
    await renderTranscript(sync);
    act(() =>
      reload(
        sync,
        threadView({
          entries: [
            userEntry(1, "build it"),
            noticeRow({
              seq: 2,
              notice: "merge_conflict",
              text: "Merging canopy/t-auth into canopy/t-list conflicted",
              files,
            }),
          ],
        }),
      ),
    );
    const line = await screen.findByText("Merging canopy/t-auth into canopy/t-list conflicted");
    const row = line.closest("[data-row-key]");
    if (!(row instanceof HTMLElement)) throw new Error("no notice row");
    expect(row).toHaveAttribute("data-row-key", "n2");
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
      reload(
        sync,
        threadView({
          entries: [
            userEntry(1, "go"),
            noticeRow({
              seq: 2,
              notice: "skill_missing",
              text: "Skill tdd is missing from disk; this thread runs without it.",
            }),
            noticeRow({
              seq: 3,
              notice: "extension_failed",
              text: "Extension e1 failed to load.",
            }),
          ],
        }),
      ),
    );
    const skill = await screen.findByText(
      "Skill tdd is missing from disk; this thread runs without it.",
    );
    expect(skill.closest("[data-row-key]")).toHaveAttribute("data-row-key", "n2");
    const ext = screen.getByText("Extension e1 failed to load.");
    expect(ext.closest("[data-row-key]")).toHaveAttribute("data-row-key", "n3");
  });

  it("renders custom and command notices as muted lines with their text (F56)", async () => {
    const sync = createThreadSync("t1");
    await renderTranscript(sync);
    act(() =>
      reload(
        sync,
        threadView({
          entries: [
            userEntry(1, "go"),
            noticeRow({ seq: 2, notice: "custom", text: "Plan saved" }),
            noticeRow({ seq: 3, notice: "command", text: "$ ls (exit 0)\na\nb" }),
          ],
        }),
      ),
    );
    const custom = await screen.findByText("Plan saved");
    expect(custom.closest("[data-row-key]")).toHaveAttribute("data-row-key", "n2");
    expect(custom.closest("[data-role='notice']")).toHaveClass("text-muted-foreground");
    const command = screen.getByText(/\$ ls \(exit 0\)/);
    expect(command.textContent).toBe("$ ls (exit 0)\na\nb");
    expect(command).toHaveClass("whitespace-pre-wrap");
    expect(command.closest("[data-row-key]")).toHaveAttribute("data-row-key", "n3");
    expect(command.closest("[data-role='notice']")).toHaveClass("text-muted-foreground");
  });

  it("renders a snapshot plus row upserts as user and assistant messages", async () => {
    const sync = createThreadSync("t1");
    await renderTranscript(sync);
    expect(screen.getByText("Loading the conversation…")).toBeInTheDocument();

    act(() => reload(sync, threadView({ entries: [userEntry(1, "hi")] })));
    expect(await screen.findByText("hi")).toBeInTheDocument();

    act(() =>
      sync.applyRows({
        type: "thread.rows",
        id: "t1",
        upsert: [assistantEntry(2, { parts: [textPart("Hello **there**")] })],
        remove: [],
      }),
    );
    const texts = screen.getAllByTestId("markdown").map((node) => node.textContent);
    expect(texts).toEqual(["hi", "Hello **there**"]);
  });

  it("shows a usage footer with the model and token counts", async () => {
    const sync = loaded(threadWithToolCall());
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
    const sync = loaded(threadView({ entries: [userEntry(1, "hi")] }));
    await renderTranscript(sync, "hi");
    act(() =>
      sync.applyRows({
        type: "thread.rows",
        id: "t1",
        upsert: [
          assistantEntry(2, {
            parts: [textPart("Done.")],
            turnEnd: true,
            usage: { model: "m", input: 0, output: 12, cacheRead: 0, cacheWrite: null },
          }),
        ],
        remove: [],
      }),
    );
    await screen.findByText("Done.");
    await waitFor(() => expect(usageLine()).toHaveTextContent(/^Usage: \S+ · 12 out$/));
  });

  it("collapses tool blocks by default and expands them on click", async () => {
    const user = userEvent.setup();
    const sync = loaded(threadWithToolCall());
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
    const read = toolCall({ id: "r1", name: "read", args: { path: "src/app.ts" } });
    const sync = loaded(
      threadView({
        entries: [
          userEntry(1, "go"),
          assistantEntry(2, {
            parts: [textPart("Reading."), finishedCall(read, { text: "export {};" })],
          }),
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
    const fetch = toolCall({ id: "f1", name: "web_fetch", args: { url: "https://x.dev" } });
    const sync = loaded(
      threadView({
        entries: [
          userEntry(1, "go"),
          assistantEntry(2, {
            parts: [textPart("Fetching."), finishedCall(fetch, { text: "<html>" })],
          }),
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
    const run = toolCall({ id: "x1", name: "run", args: { argv: ["pnpm", "test", "a b"] } });
    const sync = loaded(
      threadView({
        entries: [
          userEntry(1, "go"),
          assistantEntry(2, {
            parts: [
              textPart("Testing."),
              finishedCall(run, {
                text: "1 failed\n[exit code 1]",
                isError: true,
                exitCode: 1,
              }),
            ],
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
    const shot = toolCall({ id: "s1", name: "screenshot", args: { url: "http://x" } });
    const sync = loaded(
      threadView({
        entries: [
          userEntry(1, "go"),
          assistantEntry(2, {
            parts: [
              textPart("Shooting."),
              finishedCall(shot, {
                text: "ok",
                images: [{ type: "image", data: "AAAA", mimeType: "image/png" }],
              }),
            ],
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
    const sync = loaded(
      running([
        userEntry(1, "go"),
        assistantEntry(2, { parts: [textPart("Let me look."), LS_CALL] }),
      ]),
    );
    const output = (append: string, droppedLines = 0) =>
      act(() =>
        sync.applyToolOutput({
          type: "thread.toolOutput",
          id: "t1",
          callId: "call-1",
          append,
          replace: false,
          droppedLines,
        }),
      );
    output("app\n");
    await renderTranscript(sync, "Let me look.");

    const trigger = toolTrigger("ls -la src");
    expect(trigger).toHaveTextContent(/running/i);
    await user.click(trigger);
    expect(screen.getByLabelText("Output so far")).toHaveTextContent("app");

    output("features\n");
    expect(screen.getByLabelText("Output so far")).toHaveTextContent(/app\s+features/);
    expect(screen.queryByText(/trimmed/)).not.toBeInTheDocument();

    output("", 1200);
    expect(screen.getByText(/1,200 earlier lines were trimmed/)).toBeInTheDocument();
  });

  it("shows a failed run's reason, queued follow-ups and missed entries", async () => {
    const sync = loaded(
      threadView({
        entries: [
          userEntry(1, "a"),
          gapRow({ seq: 2, before: "u1", after: "u9" }),
          userEntry(9, "after the gap"),
          failureRow({ seq: 10, text: "The model request failed. 429 rate limited" }),
          queuedRow({ seq: 11, mode: "followUp", text: "and then?" }),
        ],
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
    const sync = loaded(
      threadView({
        entries: [
          userEntry(1, "plan it"),
          assistantEntry(2, { parts: [textPart("Here is the plan")], end: "outputLimit" }),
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
      assistantEntry(seq, { parts: [textPart(text)], end: "error", error: "529 overloaded" });
    const sync = loaded(
      threadView({
        entries: [
          userEntry(1, "first"),
          failedReply(2, "older failure"),
          userEntry(3, "again"),
          failedReply(4, "latest failure"),
        ],
      }),
    );
    await renderTranscript(sync, "latest failure", {
      retry: <button type="button">Retry</button>,
    });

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
    const sync = loaded(
      threadView({
        entries: [
          assistantEntry(1, { parts: [textPart("failed")], end: "error" }),
          userEntry(2, "moved on"),
        ],
      }),
    );
    await renderTranscript(sync, "moved on", { retry: <button type="button">Retry</button> });

    expect(screen.queryByText("Retry")).toBeNull();
  });

  it("re-renders only the live row when a token arrives", async () => {
    const sync = loaded(
      running([
        userEntry(1, "first question"),
        finishedReply(2),
        liveRow({ seq: 3, parts: [textPart("Stre")] }),
      ]),
    );
    await renderTranscript(sync, "first question");
    expect(screen.getByText("Stre")).toBeInTheDocument();

    markdownRenders.clear();
    for (const append of ["am", "ing", " on"]) {
      act(() =>
        sync.applyStream({ type: "thread.stream", id: "t1", key: "live", part: 0, append }),
      );
    }

    expect(screen.getByText("Streaming on")).toBeInTheDocument();
    expect(markdownRenders.get("first question")).toBeUndefined();
    expect(markdownRenders.get("Let me look.")).toBeUndefined();
    expect([...markdownRenders.keys()]).toEqual(["Stream", "Streaming", "Streaming on"]);
  });

  it("marks a call the model is still writing as Writing, and earlier calls as Waiting", async () => {
    const sync = loaded(running([userEntry(1, "plan it")]));
    await renderTranscript(sync, "plan it");
    act(() =>
      sync.applyRows({
        type: "thread.rows",
        id: "t1",
        upsert: [
          liveRow({
            seq: 2,
            parts: [
              thinkingPart("Drafting the briefs."),
              textPart("Proposing wave 1."),
              toolCall({ id: "r1", name: "read", args: { path: "spec.md" }, status: "waiting" }),
              toolCall({
                id: "p1",
                name: PROPOSE_THREADS_TOOL_NAME,
                args: { threads: [{ key: "t01" }] },
                status: "waiting",
              }),
            ],
          }),
        ],
        remove: [],
      }),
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
    const sync = loaded(running([userEntry(1, "plan it")]));
    await renderTranscript(sync, "plan it");
    // Thread 5772's live reply: thinking, then propose_threads still being written.
    act(() =>
      sync.applyRows({
        type: "thread.rows",
        id: "t1",
        upsert: [
          liveRow({
            seq: 2,
            parts: [
              thinkingPart("Drafting the briefs."),
              toolCall({ id: "p1", name: PROPOSE_THREADS_TOOL_NAME, status: "waiting" }),
            ],
          }),
        ],
        remove: [],
      }),
    );

    expect(screen.getByText("Writing…")).toBeInTheDocument();
    // The call already spins: "Working…" stays for screen readers only.
    expect(screen.getByText("Working…")).toHaveClass("sr-only");
    // No plan at the call yet, so no card step: a gutter dot beside nothing.
    const stepBodies = [...document.querySelectorAll("[data-role=assistant] .grid > .min-w-0")];
    expect(stepBodies.filter((body) => body.childNodes.length === 0)).toEqual([]);
  });

  it("keeps thinking open while its turn runs, then folds it once the turn is done", async () => {
    const sync = loaded(running([userEntry(1, "plan it")]));
    await renderTranscript(sync, "plan it");
    const thinking = "I'm weighing the gate options.\n\nI'm settling the contracts.";
    act(() =>
      sync.applyRows({
        type: "thread.rows",
        id: "t1",
        upsert: [liveRow({ seq: 2, parts: [thinkingPart(thinking)] })],
        remove: [],
      }),
    );
    const trigger = () => screen.getByText(/^(Thinking|Thought)$/).closest("button");
    expect(screen.getByText("Thinking")).toBeInTheDocument();
    expect(trigger()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/I'm settling the contracts\./)).toBeInTheDocument();

    act(() => {
      sync.applyRows({
        type: "thread.rows",
        id: "t1",
        upsert: [
          assistantEntry(2, {
            parts: [thinkingPart(thinking), textPart("Here is the plan.")],
            turnEnd: true,
          }),
        ],
        remove: ["live"],
      });
      sync.applyComposer({ type: "thread.composer", id: "t1", composer: idleComposer() });
    });
    expect(await screen.findByText("Here is the plan.")).toBeInTheDocument();
    expect(screen.getByText("Thought")).toBeInTheDocument();
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText(/I'm settling the contracts\./)).toBeNull();
  });

  it("draws the action cards under the last row, above the queued message", async () => {
    const sync = loaded(threadWithToolCall());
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
    const sync = loaded(threadView({ entries: [] }));
    await renderTranscript(sync, "No messages yet.", {
      actions: <button type="button">Merge into base</button>,
    });
    expect(screen.getByRole("button", { name: "Merge into base" })).toBeInTheDocument();
  });

  it("draws an open fork group card under the last row, and a settled one under its anchor's row", async () => {
    const sync = loaded(
      threadView({ entries: [...threadWithToolCall().rows, userEntry(4, "Carry on.")] }),
    );
    const group = (state: "open" | "settled") =>
      forkGroup({ id: "g1", anchorKey: "a2", branches: [], state });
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
      "a2",
    );
  });

  it("draws each fork group card under its anchor's row and redraws it on a new list", async () => {
    const sync = loaded(threadWithToolCall());
    const group = (settled: boolean) =>
      forkGroup({
        id: "g1",
        anchorKey: "a2",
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
    expect(screen.getByTestId("card").closest("[data-row-key]")).toHaveAttribute(
      "data-row-key",
      "a2",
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
