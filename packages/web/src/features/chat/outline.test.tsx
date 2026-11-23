import { createThreadSync } from "@/features/sync";
import { assistantEntry, assistantMessage, threadView, userEntry } from "@/mocks/thread-fixtures";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Lexer } from "marked";
import { describe, expect, it, vi } from "vitest";
import { Outline, OutlineSheet } from "./outline";
import { createTranscriptNav, TranscriptNavContext, type TranscriptNav } from "./transcript-nav";

const plan = assistantMessage({
  content: [
    {
      type: "text",
      text: "# Plan\n\n## Step one\n\ntext\n\n```md\n# not a heading\n```\n\n## Step two",
    },
  ],
});
const plain = assistantMessage({ content: [{ type: "text", text: "Just an answer." }] });

function setup(
  entries: readonly unknown[] = [userEntry(1, "Make a plan"), assistantEntry(2, plan)],
) {
  const sync = createThreadSync("t1");
  sync.applyValue(threadView({ entries }));
  const real = createTranscriptNav();
  const nav: TranscriptNav = {
    ...real,
    scrollToRow: vi.fn<TranscriptNav["scrollToRow"]>(),
    scrollToHeading: vi.fn<TranscriptNav["scrollToHeading"]>(),
    scrollToLatest: vi.fn<TranscriptNav["scrollToLatest"]>(),
  };
  return { sync, nav };
}

function renderOutline({ sync, nav }: ReturnType<typeof setup>) {
  return render(
    <TranscriptNavContext value={nav}>
      <Outline store={sync.store} />
    </TranscriptNavContext>,
  );
}

describe("Outline", () => {
  it("lists each message and the headings under it, skipping code", () => {
    renderOutline(setup());
    const outline = screen.getByRole("navigation", { name: "Outline" });
    expect(within(outline).getByRole("button", { name: /Make a plan/ })).toBeInTheDocument();
    // The first heading is the message's label, so it is not repeated under it.
    expect(within(outline).getByRole("button", { name: /Plan$/ })).toBeInTheDocument();
    const headings = within(outline).getByRole("list", { name: "Headings in Plan" });
    expect(
      within(headings)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Step one", "Step two"]);
  });

  it("scrolls to a message, a heading, and the latest message", async () => {
    const user = userEvent.setup();
    const state = setup();
    renderOutline(state);
    await user.click(screen.getByRole("button", { name: /Make a plan/ }));
    expect(state.nav.scrollToRow).toHaveBeenCalledWith(0);
    await user.click(screen.getByRole("button", { name: "Step two" }));
    expect(state.nav.scrollToHeading).toHaveBeenCalledWith({
      row: 1,
      key: expect.any(String),
      index: 2,
    });
    await user.click(screen.getByRole("button", { name: "Latest" }));
    expect(state.nav.scrollToLatest).toHaveBeenCalled();
  });

  it("nests the reply under the user's message, with no role labels, and collapses on request", async () => {
    const user = userEvent.setup();
    const state = setup();
    const onCollapse = vi.fn<() => void>();
    render(
      <TranscriptNavContext value={state.nav}>
        <Outline store={state.sync.store} onCollapse={onCollapse} />
      </TranscriptNavContext>,
    );
    const outline = screen.getByRole("navigation", { name: "Outline" });
    expect(within(outline).queryByText("You")).not.toBeInTheDocument();
    expect(within(outline).queryByText("AI")).not.toBeInTheDocument();
    expect(within(outline).getByRole("heading", { name: "Outline" })).toBeInTheDocument();
    // "↓ Latest" ends the list.
    expect(within(outline).getAllByRole("button").at(-1)).toHaveAccessibleName("Latest");
    await user.click(within(outline).getByRole("button", { name: "Hide outline" }));
    expect(onCollapse).toHaveBeenCalledOnce();
  });

  it("marks the message at the top of the transcript as it scrolls", () => {
    const state = setup();
    renderOutline(state);
    const current = () => screen.getByRole("button", { current: "location" }).textContent;
    expect(current()).toContain("Make a plan");
    act(() => state.nav.store.setState({ topRow: 1 }));
    expect(current()).toContain("Plan");
  });

  it("lexes no streamed token, and lists a message's headings once it finishes", () => {
    const state = setup([userEntry(1, "Make a plan")]);
    act(() =>
      state.sync.applyOps([
        ["s", ["docs", "pi.live"], { run: { taskId: "task-1", inputs: [], turns: 1 } }],
        [
          "s",
          ["docs", "pi.live", "generation"],
          { attempt: 0, message: assistantMessage({ content: [{ type: "text", text: "# Pl" }] }) },
        ],
      ]),
    );
    renderOutline(state);
    const lex = vi.spyOn(Lexer, "lex");
    try {
      for (const token of ["an\n\n", "## Step one\n\n", "## Step two"]) {
        act(() =>
          state.sync.applyOps([
            ["a", ["docs", "pi.live", "generation", "message", "content", 0, "text"], token],
          ]),
        );
      }
      expect(lex).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Step one" })).not.toBeInTheDocument();

      act(() =>
        state.sync.applyOps([
          ["d", ["docs", "pi.live", "run"]],
          ["d", ["docs", "pi.live", "generation"]],
          // A message object no other test has lexed, so the cache can't answer for it.
          ["p", ["entries"], 1, 0, [assistantEntry(2, { ...plan })]],
        ]),
      );
      expect(lex).toHaveBeenCalledTimes(1);
      expect(screen.getByRole("button", { name: "Step one" })).toBeInTheDocument();
    } finally {
      lex.mockRestore();
    }
  });
});

describe("OutlineSheet", () => {
  it("opens as a dialog, and a pick closes it before scrolling", async () => {
    const user = userEvent.setup();
    const state = setup([userEntry(1, "Make a plan"), assistantEntry(2, plain)]);
    render(
      <TranscriptNavContext value={state.nav}>
        <OutlineSheet store={state.sync.store} />
      </TranscriptNavContext>,
    );
    await user.click(screen.getByRole("button", { name: "Outline" }));
    const dialog = await screen.findByRole("dialog", { name: "Outline" });
    await user.click(within(dialog).getByRole("button", { name: /Just an answer/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    await waitFor(() => expect(state.nav.scrollToRow).toHaveBeenCalledWith(1));
  });
});
