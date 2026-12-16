import type { ThreadStatus } from "@pi-canopy/shared/contract/threads/thread-fields";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  createTranscriptNav,
  TranscriptNavContext,
  type TranscriptNav,
} from "../../transcript/scroll/transcript-nav";
import { StatusJump, WaitingBar } from "../status-jump";

function setup(status: ThreadStatus) {
  const nav: TranscriptNav = createTranscriptNav();
  const scrollToRow = vi.spyOn(nav, "scrollToRow").mockImplementation(() => {});
  const scrollToLatest = vi.spyOn(nav, "scrollToLatest").mockImplementation(() => {});
  render(
    <TranscriptNavContext value={nav}>
      <StatusJump status={status} />
      <WaitingBar status={status} />
    </TranscriptNavContext>,
  );
  return { nav, scrollToRow, scrollToLatest };
}

const question = { row: 7, questions: ["Page size?", "HTTP or WebSocket?"] };

describe("StatusJump", () => {
  it("jumps from Needs you to the open question", async () => {
    const { nav, scrollToRow } = setup({ kind: "needs_you", cause: "ask_user" });
    act(() => nav.store.setState({ jumps: { question, failure: undefined } }));
    await userEvent.click(screen.getByRole("button", { name: /Go to the open question/ }));
    expect(scrollToRow).toHaveBeenCalledWith(7);
  });

  it("jumps from Failed to the error, and to the latest when it has none", async () => {
    const { nav, scrollToRow, scrollToLatest } = setup({ kind: "failed", reason: "529" });
    await userEvent.click(screen.getByRole("button", { name: /Go to the latest/ }));
    expect(scrollToLatest).toHaveBeenCalledOnce();
    act(() => nav.store.setState({ jumps: { question: undefined, failure: 3 } }));
    await userEvent.click(screen.getByRole("button", { name: /Go to the error/ }));
    expect(scrollToRow).toHaveBeenCalledWith(3);
  });

  it("is a plain chip on a done thread", () => {
    setup({ kind: "done" });
    expect(screen.queryByRole("button")).toBeNull();
  });
});

describe("WaitingBar", () => {
  it("shows only while the open question is out of view, and jumps to it", async () => {
    const { nav, scrollToRow } = setup({ kind: "needs_you", cause: "ask_user" });
    act(() =>
      nav.store.setState({ jumps: { question, failure: undefined }, topRow: 6, bottomRow: 8 }),
    );
    expect(screen.queryByText(/Waiting on/)).toBeNull();

    act(() => nav.store.setState({ topRow: 0, bottomRow: 4 }));
    expect(screen.getByText("Waiting on 2 answers: Page size? · HTTP or WebSocket?")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Answer" }));
    expect(scrollToRow).toHaveBeenCalledWith(7);
  });
});
