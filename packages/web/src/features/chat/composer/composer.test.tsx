import { createThreadSync } from "@/features/sync/thread-store";
import { assistantMessage, threadView, userEntry } from "@/mocks/thread-fixtures";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { VirtuosoMockContext } from "react-virtuoso";
import { describe, expect, it, vi } from "vitest";
import { ChatDropzone } from "./composer";
import { Transcript } from "../transcript/transcript";

/** Counts composer renders: the composer re-renders its textarea every time it renders. */
const textareaRenders = vi.hoisted(() => ({ count: 0 }));

vi.mock("react-textarea-autosize", () => ({
  default: ({ minRows: _min, maxRows: _max, ...props }: Record<string, unknown>) => {
    textareaRenders.count += 1;
    return <textarea {...props} />;
  },
}));

describe("ChatDropzone", () => {
  it("does not re-render the composer when a token streams in", async () => {
    const sync = createThreadSync("t1");
    sync.applyValue(
      threadView({
        entries: [userEntry(1, "question")],
        docs: { "pi.live": { run: { taskId: "task-1", inputs: [], turns: 1 } } },
      }),
    );
    render(
      <VirtuosoMockContext.Provider value={{ viewportHeight: 4000, itemHeight: 100 }}>
        <QueryClientProvider client={new QueryClient()}>
          <ChatDropzone threadId="t1" store={sync.store}>
            <Transcript sync={sync} />
          </ChatDropzone>
        </QueryClientProvider>
      </VirtuosoMockContext.Provider>,
    );
    await screen.findByText("question");
    const partial = assistantMessage({ content: [{ type: "text", text: "Stre" }] });
    act(() =>
      sync.applyOps([["s", ["docs", "pi.live", "generation"], { attempt: 0, message: partial }]]),
    );
    await screen.findByText("Stre");

    textareaRenders.count = 0;
    for (const token of ["am", "ing"]) {
      act(() =>
        sync.applyOps([
          ["a", ["docs", "pi.live", "generation", "message", "content", 0, "text"], token],
        ]),
      );
    }
    expect(await screen.findByText("Streaming")).toBeInTheDocument();
    expect(textareaRenders.count).toBe(0);

    // The run ending is the one store change the composer does follow (Stop goes away).
    act(() =>
      sync.applyOps([
        ["d", ["docs", "pi.live", "run"]],
        ["d", ["docs", "pi.live", "generation"]],
      ]),
    );
    expect(screen.queryByRole("button", { name: "Stop the run (Esc)" })).not.toBeInTheDocument();
    expect(textareaRenders.count).toBe(1);
  });

  it("swaps Send for Stop while a run streams, and brings Send back for a follow-up", async () => {
    const sync = createThreadSync("t1");
    sync.applyValue(
      threadView({
        entries: [userEntry(1, "question")],
        docs: { "pi.live": { run: { taskId: "task-1", inputs: [], turns: 1 } } },
      }),
    );
    render(
      <VirtuosoMockContext.Provider value={{ viewportHeight: 4000, itemHeight: 100 }}>
        <QueryClientProvider client={new QueryClient()}>
          <ChatDropzone threadId="t1" store={sync.store}>
            <Transcript sync={sync} />
          </ChatDropzone>
        </QueryClientProvider>
      </VirtuosoMockContext.Provider>,
    );
    const stop = await screen.findByRole("button", { name: "Stop the run (Esc)" });
    expect(stop).toHaveTextContent("Stop");
    expect(screen.queryByRole("button", { name: "Send" })).not.toBeInTheDocument();

    fireEvent.change(screen.getByRole("textbox", { name: "Message text" }), {
      target: { value: "and one more thing" },
    });
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "Stop the run (Esc)" })).toBeInTheDocument();

    act(() => sync.applyOps([["d", ["docs", "pi.live", "run"]]]));
    expect(screen.queryByRole("button", { name: "Stop the run (Esc)" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
  });
});
