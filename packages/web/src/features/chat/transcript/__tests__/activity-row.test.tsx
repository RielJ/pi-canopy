import { createThreadSync, type ThreadSync } from "@/features/sync/thread-store";
import { assistantEntry, snapshotMessage, threadView, userEntry } from "@/mocks/thread-fixtures";
import {
  finishedCall,
  liveRow,
  MOCK_EPOCH,
  textPart,
  thinkingPart,
  toolCall,
} from "@/mocks/row-builder";
import type { TranscriptRow } from "@pi-canopy/shared/contract/transcript/transcript-rows";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { VirtuosoMockContext } from "react-virtuoso";
import { describe, expect, it } from "vitest";
import { Transcript } from "../transcript";

/** A run in flight is a `live` row after the last reply. */
const LIVE = liveRow({ seq: 99, parts: [] });

/** `count` reads, one per reply; `running` leaves them without a result. */
function reads(count: number, { first = 2, running = false } = {}): TranscriptRow[] {
  return Array.from({ length: count }, (_, offset) => {
    const call = toolCall({
      id: `c${offset}`,
      name: "read",
      args: { path: `src/file-${offset}.ts` },
    });
    return assistantEntry(first + offset, {
      parts: [running ? call : finishedCall(call, { text: "ok" })],
    });
  });
}

/** The snapshot of a thread that opens with a user message, then `entries`. */
function view(entries: readonly TranscriptRow[], live = false) {
  return snapshotMessage(
    "t1",
    threadView({ entries: [userEntry(1, "Look around."), ...entries, ...(live ? [LIVE] : [])] }),
  );
}

async function renderTranscript(sync: ThreadSync) {
  render(
    <VirtuosoMockContext.Provider value={{ viewportHeight: 4000, itemHeight: 100 }}>
      <Transcript sync={sync} />
    </VirtuosoMockContext.Provider>,
  );
  await screen.findByText("Look around.");
}

/** A thread that has loaded `entries` (with a run in flight when `live`). */
function loaded(entries: readonly TranscriptRow[], live = false): ThreadSync {
  const sync = createThreadSync("t1");
  sync.applySnapshot(view(entries, live));
  return sync;
}

/**
 * The button holding `text`. Virtuoso keeps the list `visibility: hidden` in jsdom (no layout),
 * which also empties accessible names, so buttons are found by their text.
 */
function buttonWith(text: string | RegExp): HTMLElement {
  const button = screen.getByText(text).closest("button");
  if (button === null) throw new Error(`no button contains "${String(text)}"`);
  return button;
}

function activityButton(): HTMLElement {
  return buttonWith(/^Explored \d+ files$/);
}

describe("activity row (FR-30a)", () => {
  it("collapses a run of reads into one Explored line that expands to each call", async () => {
    await renderTranscript(loaded(reads(4)));

    const button = activityButton();
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByTestId("activity-summary")).toHaveTextContent(/^Explored 4 files$/);
    // Its targets show as chips, by file name.
    expect(screen.getByText("file-0.ts")).toBeInTheDocument();
    expect(screen.getByText("file-3.ts")).toBeInTheDocument();
    expect(screen.queryByText("src/file-3.ts")).not.toBeInTheDocument();

    await userEvent.click(button);
    expect(activityButton()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("src/file-3.ts")).toBeInTheDocument();
  });

  it("leaves a single read as its own line", async () => {
    await renderTranscript(loaded(reads(1)));

    expect(screen.queryByTestId("activity-summary")).not.toBeInTheDocument();
    expect(screen.getByText("src/file-0.ts")).toBeInTheDocument();
  });

  it("never folds an edit into the Explored line", async () => {
    const edit = assistantEntry(4, {
      parts: [toolCall({ id: "e", name: "edit", args: { path: "src/a.ts" } })],
    });
    await renderTranscript(loaded([...reads(2), edit]));

    expect(screen.getByTestId("activity-summary")).toHaveTextContent("Explored 2 files");
    expect(screen.getByText("src/a.ts")).toBeInTheDocument();
  });

  it("stays open while the run goes on, counts its calls, and folds when the run ends", async () => {
    const sync = loaded(reads(4), true);
    await renderTranscript(sync);
    expect(screen.getByText("4 tool calls")).toBeInTheDocument();
    // One spinner: the running group's. "Working…" stays for screen readers only.
    expect(screen.getByText("Working…")).toHaveClass("sr-only");
    // Open by itself while its run is in flight.
    expect(activityButton()).toHaveAttribute("aria-expanded", "true");

    act(() => sync.applySnapshot(view(reads(5), true)));

    expect(activityButton()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("activity-summary")).toHaveTextContent("Explored 5 files");
    expect(screen.getByText("src/file-4.ts")).toBeInTheDocument();
    expect(screen.getByText("5 tool calls")).toBeInTheDocument();

    // The run ended: no running count, and the group folds.
    act(() => sync.applySnapshot(view(reads(5))));
    expect(screen.queryByText("5 tool calls")).not.toBeInTheDocument();
    expect(activityButton()).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps a group the user closed closed while its run goes on", async () => {
    const sync = loaded(reads(4), true);
    await renderTranscript(sync);
    await userEvent.click(activityButton());
    act(() => sync.applySnapshot(view(reads(5), true)));
    expect(activityButton()).toHaveAttribute("aria-expanded", "false");
  });

  it("shows Working… when nothing above it spins", async () => {
    const note = assistantEntry(2, { parts: [textPart("Let me check.")] });
    await renderTranscript(loaded([note], true));
    expect(screen.getByText("Working…")).not.toHaveClass("sr-only");
  });

  it("keeps Working… for screen readers only under a call that is still running", async () => {
    await renderTranscript(loaded(reads(1, { running: true }), true));
    expect(screen.getByText("Working…")).toHaveClass("sr-only");
  });

  it("puts a Worked for line above a turn's answer, and none on a turn without tools", async () => {
    // 52 s after the user's message (row 1).
    const answer = {
      ...assistantEntry(4, { parts: [textPart("Both files are small.")], turnEnd: true }),
      at: MOCK_EPOCH + 1 + 52_000,
    };
    await renderTranscript(loaded([...reads(2), answer]));

    expect(screen.getByTestId("worked-divider")).toHaveTextContent(/^Worked for 52s·2 calls$/);

    render(
      <VirtuosoMockContext.Provider value={{ viewportHeight: 4000, itemHeight: 100 }}>
        <Transcript sync={loaded([answer])} />
      </VirtuosoMockContext.Provider>,
    );
    expect(screen.getAllByTestId("worked-divider")).toHaveLength(1);
  });

  it("shows a thinking block collapsed, with its title and the response's duration", async () => {
    // `durationMs` is the whole response's time.
    const reply = {
      ...assistantEntry(2, {
        parts: [
          thinkingPart("**Mapping the routes**\nThe router lives in app/."),
          textPart("The routes are in app/router.tsx."),
        ],
      }),
      durationMs: 12_400,
    };
    await renderTranscript(loaded([reply]));

    const thinking = buttonWith("Mapping the routes");
    expect(thinking).toHaveAttribute("aria-expanded", "false");
    expect(thinking).toHaveTextContent(/^Mapping the routes\s*· 12s$/);
    expect(screen.queryByText(/The router lives in app/)).not.toBeInTheDocument();
  });

  it("expands thinking to markdown without repeating the title", async () => {
    const thinking = "**Finding the route table**\n\nThe table is in **app.ts**.";
    await renderTranscript(loaded([assistantEntry(2, { parts: [thinkingPart(thinking)] })]));

    await userEvent.click(buttonWith("Finding the route table"));

    const body = await screen.findByTestId("thinking-body");
    expect(body).toHaveTextContent("The table is in app.ts.");
    expect(body).not.toHaveTextContent("**");
    expect(body).not.toHaveTextContent("Finding the route table");
    expect(body.querySelector('[data-streamdown="strong"]')).toHaveTextContent("app.ts");
  });
});
