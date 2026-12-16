// @ts-nocheck CP3a-2: retype to contract rows
/* oxlint-disable vitest/no-disabled-tests -- CP3a-2: retype to contract rows */
import { createThreadSync, type ThreadSync } from "@/features/sync/thread-store";
import { assistantEntry, assistantMessage, threadView, userEntry } from "@/mocks/thread-fixtures";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { VirtuosoMockContext } from "react-virtuoso";
import { describe, expect, it } from "vitest";
import { Transcript } from "../transcript";

const LIVE = { "pi.live": { run: { taskId: "task-1", inputs: [], turns: 1 } } };

function reads(count: number, first = 2) {
  return Array.from({ length: count }, (_, offset) =>
    assistantEntry(
      first + offset,
      assistantMessage({
        content: [
          {
            type: "toolCall",
            id: `c${offset}`,
            name: "read",
            arguments: { path: `src/file-${offset}.ts` },
          },
        ],
      }),
    ),
  );
}

function view(entries: readonly unknown[], docs: Record<string, unknown> = {}) {
  return threadView({ entries: [userEntry(1, "Look around."), ...entries], docs });
}

async function renderTranscript(sync: ThreadSync) {
  render(
    <VirtuosoMockContext.Provider value={{ viewportHeight: 4000, itemHeight: 100 }}>
      <Transcript sync={sync} />
    </VirtuosoMockContext.Provider>,
  );
  await screen.findByText("Look around.");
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

// CP3a-2: retype to contract rows
describe.skip("activity row (FR-30a)", () => {
  it("collapses a run of reads into one Explored line that expands to each call", async () => {
    const sync = createThreadSync("t1");
    sync.applyValue(view(reads(4)));
    await renderTranscript(sync);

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
    const sync = createThreadSync("t1");
    sync.applyValue(view(reads(1)));
    await renderTranscript(sync);

    expect(screen.queryByTestId("activity-summary")).not.toBeInTheDocument();
    expect(screen.getByText("src/file-0.ts")).toBeInTheDocument();
  });

  it("never folds an edit into the Explored line", async () => {
    const sync = createThreadSync("t1");
    const edit = assistantEntry(
      4,
      assistantMessage({
        content: [{ type: "toolCall", id: "e", name: "edit", arguments: { path: "src/a.ts" } }],
      }),
    );
    sync.applyValue(view([...reads(2), edit]));
    await renderTranscript(sync);

    expect(screen.getByTestId("activity-summary")).toHaveTextContent("Explored 2 files");
    expect(screen.getByText("src/a.ts")).toBeInTheDocument();
  });

  it("stays open while the run goes on, counts its calls, and folds when the run ends", async () => {
    const sync = createThreadSync("t1");
    sync.applyValue(view(reads(4), LIVE));
    await renderTranscript(sync);
    expect(screen.getByText("4 tool calls")).toBeInTheDocument();
    // One spinner: the running group's. "Working…" stays for screen readers only.
    expect(screen.getByText("Working…")).toHaveClass("sr-only");
    // Open by itself while its run is in flight.
    expect(activityButton()).toHaveAttribute("aria-expanded", "true");

    act(() => sync.applyValue(view(reads(5), LIVE)));

    expect(activityButton()).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("activity-summary")).toHaveTextContent("Explored 5 files");
    expect(screen.getByText("src/file-4.ts")).toBeInTheDocument();
    expect(screen.getByText("5 tool calls")).toBeInTheDocument();

    // The run ended: no running count, and the group folds.
    act(() => sync.applyValue(view(reads(5))));
    expect(screen.queryByText("5 tool calls")).not.toBeInTheDocument();
    expect(activityButton()).toHaveAttribute("aria-expanded", "false");
  });

  it("keeps a group the user closed closed while its run goes on", async () => {
    const sync = createThreadSync("t1");
    sync.applyValue(view(reads(4), LIVE));
    await renderTranscript(sync);
    await userEvent.click(activityButton());
    act(() => sync.applyValue(view(reads(5), LIVE)));
    expect(activityButton()).toHaveAttribute("aria-expanded", "false");
  });

  it("shows Working… when nothing above it spins", async () => {
    const sync = createThreadSync("t1");
    const note = assistantMessage({ content: [{ type: "text", text: "Let me check." }] });
    sync.applyValue(view([assistantEntry(2, note)], LIVE));
    await renderTranscript(sync);
    expect(screen.getByText("Working…")).not.toHaveClass("sr-only");
  });

  it("keeps Working… for screen readers only under a call that is still running", async () => {
    const sync = createThreadSync("t1");
    sync.applyValue(view(reads(1), LIVE));
    await renderTranscript(sync);
    expect(screen.getByText("Working…")).toHaveClass("sr-only");
  });

  it("puts a Worked for line above a turn's answer, and none on a turn without tools", async () => {
    const sync = createThreadSync("t1");
    const answer = assistantEntry(4, {
      ...assistantMessage({ content: [{ type: "text", text: "Both files are small." }] }),
      // 52 s after the user's message (entry 1).
      timestamp: 1_700_000_052_001,
    });
    sync.applyValue(view([...reads(2), answer]));
    await renderTranscript(sync);

    expect(screen.getByTestId("worked-divider")).toHaveTextContent(/^Worked for 52s·2 calls$/);

    const plain = createThreadSync("t1");
    plain.applyValue(view([answer]));
    render(
      <VirtuosoMockContext.Provider value={{ viewportHeight: 4000, itemHeight: 100 }}>
        <Transcript sync={plain} />
      </VirtuosoMockContext.Provider>,
    );
    expect(screen.getAllByTestId("worked-divider")).toHaveLength(1);
  });

  it("shows a thinking block collapsed, with its title and the response's duration", async () => {
    const sync = createThreadSync("t1");
    // The wire message as pi-ai records it: `durationMs` is the whole response's time.
    const message = {
      ...assistantMessage({
        content: [
          { type: "thinking", thinking: "**Mapping the routes**\nThe router lives in app/." },
          { type: "text", text: "The routes are in app/router.tsx." },
        ],
      }),
      durationMs: 12_400,
    };
    sync.applyValue(view([assistantEntry(2, message)]));
    await renderTranscript(sync);

    const thinking = buttonWith("Mapping the routes");
    expect(thinking).toHaveAttribute("aria-expanded", "false");
    expect(thinking).toHaveTextContent(/^Mapping the routes\s*· 12s$/);
    expect(screen.queryByText(/The router lives in app/)).not.toBeInTheDocument();
  });

  it("expands thinking to markdown without repeating the title", async () => {
    const sync = createThreadSync("t1");
    const thinking = "**Finding the route table**\n\nThe table is in **app.ts**.";
    sync.applyValue(
      view([assistantEntry(2, assistantMessage({ content: [{ type: "thinking", thinking }] }))]),
    );
    await renderTranscript(sync);

    await userEvent.click(buttonWith("Finding the route table"));

    const body = await screen.findByTestId("thinking-body");
    expect(body).toHaveTextContent("The table is in app.ts.");
    expect(body).not.toHaveTextContent("**");
    expect(body).not.toHaveTextContent("Finding the route table");
    expect(body.querySelector('[data-streamdown="strong"]')).toHaveTextContent("app.ts");
  });
});
