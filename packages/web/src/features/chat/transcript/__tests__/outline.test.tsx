import { createThreadSync } from "@/features/sync/thread-store";
import { idleComposer, liveRow, textPart } from "@/mocks/row-builder";
import { assistantEntry, snapshotMessage, threadView, userEntry } from "@/mocks/thread-fixtures";
import type { TranscriptRow } from "@pi-canopy/shared/contract/transcript/transcript-rows";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Lexer } from "marked";
import { describe, expect, it, vi } from "vitest";
import { JumpBar, Outline, OutlineSheet } from "../outline";
import {
  createTranscriptNav,
  TranscriptNavContext,
  type TranscriptNav,
} from "../scroll/transcript-nav";

const PLAN_TEXT = "# Plan\n\n## Step one\n\ntext\n\n```md\n# not a heading\n```\n\n## Step two";
const plan = assistantEntry(2, { parts: [textPart(PLAN_TEXT)] });
const plain = assistantEntry(2, { parts: [textPart("Just an answer.")] });

function setup(entries: readonly TranscriptRow[] = [userEntry(1, "Make a plan"), plan]) {
  const sync = createThreadSync("t1");
  sync.applySnapshot(snapshotMessage("t1", threadView({ entries })));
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
    // The first heading is the reply's first line, so it is not repeated under it.
    expect(
      within(within(outline).getByRole("list"))
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Make a plan", "Plan", "Step one", "Step two"]);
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

  it("marks the one line whose section is at the top: the message, the reply, then a heading", () => {
    const state = setup();
    renderOutline(state);
    const current = () =>
      screen.getAllByRole("button", { current: "location" }).map((item) => item.textContent);
    expect(current()).toEqual(["Make a plan"]);
    act(() => state.nav.store.setState({ topRow: 1, headingsAbove: 0 }));
    expect(current()).toEqual(["Plan"]);
    act(() => state.nav.store.setState({ topRow: 1, headingsAbove: 3 }));
    expect(current()).toEqual(["Step two"]);
    act(() => state.nav.store.setState({ topRow: 1, headingsAbove: 2 }));
    expect(current()).toEqual(["Step one"]);
  });

  it("lexes no streamed token, and lists a message's headings once it finishes", () => {
    const state = setup([
      userEntry(1, "Make a plan"),
      liveRow({ seq: 2, parts: [textPart("# Pl")] }),
    ]);
    act(() =>
      state.sync.applyComposer({
        type: "thread.composer",
        id: "t1",
        composer: idleComposer({ running: true }),
      }),
    );
    renderOutline(state);
    const lex = vi.spyOn(Lexer, "lex");
    try {
      for (const append of ["an\n\n", "## Step one\n\n", "## Step two"]) {
        act(() =>
          state.sync.applyStream({ type: "thread.stream", id: "t1", key: "live", part: 0, append }),
        );
      }
      expect(lex).not.toHaveBeenCalled();
      expect(screen.queryByRole("button", { name: "Step one" })).not.toBeInTheDocument();

      act(() => {
        // A row object no other test has lexed, so the cache can't answer for it.
        state.sync.applyRows({
          type: "thread.rows",
          id: "t1",
          upsert: [assistantEntry(2, { parts: [textPart(PLAN_TEXT)] })],
          remove: ["live"],
        });
        state.sync.applyComposer({ type: "thread.composer", id: "t1", composer: idleComposer() });
      });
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
    const state = setup([userEntry(1, "Make a plan"), plain]);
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

  it("scrolls only the list, so the title and close button stay in view", async () => {
    const user = userEvent.setup();
    const state = setup();
    render(
      <TranscriptNavContext value={state.nav}>
        <OutlineSheet store={state.sync.store} />
      </TranscriptNavContext>,
    );
    await user.click(screen.getByRole("button", { name: "Outline" }));
    const dialog = await screen.findByRole("dialog", { name: "Outline" });
    const scroller = dialog.querySelector("[data-outline-scroller]");
    if (!(scroller instanceof HTMLElement)) throw new Error("no outline scroller");
    expect(dialog).not.toHaveClass("overflow-y-auto");
    expect(scroller).toHaveClass("overflow-y-auto");
    expect(within(scroller).getByRole("button", { name: /Make a plan/ })).toBeVisible();
    expect(scroller).not.toContainElement(within(dialog).getByRole("heading", { name: "Outline" }));
    expect(scroller).not.toContainElement(within(dialog).getByRole("button", { name: "Close" }));
  });
});

describe("JumpBar", () => {
  it("puts Latest on an opaque band while the reader is scrolled up, and drops both at the bottom", async () => {
    const user = userEvent.setup();
    const state = setup();
    render(
      <TranscriptNavContext value={state.nav}>
        <JumpBar />
      </TranscriptNavContext>,
    );
    expect(screen.queryByRole("button", { name: "Latest" })).toBeNull();

    act(() => state.nav.store.setState({ atBottom: false }));
    const latest = screen.getByRole("button", { name: "Latest" });
    const bar = latest.parentElement;
    expect(bar).toHaveAttribute("data-band");
    expect(bar).toHaveClass("from-background");
    await user.click(latest);
    expect(state.nav.scrollToLatest).toHaveBeenCalled();

    act(() => state.nav.store.setState({ atBottom: true }));
    expect(screen.queryByRole("button", { name: "Latest" })).toBeNull();
    expect(bar).not.toHaveAttribute("data-band");
  });
});
