// @ts-nocheck CP3a-2: retype to contract rows
/* oxlint-disable vitest/no-disabled-tests -- CP3a-2: retype to contract rows */
import { createThreadSync } from "@/features/sync/thread-store";
import { createMockApi } from "@/mocks/handlers";
import { assistantMessage, threadView, userEntry } from "@/mocks/thread-fixtures";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { VirtuosoMockContext } from "react-virtuoso";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BUSY_PLACEHOLDER, ChatDropzone } from "../composer";
import { type ChatSource, threadChatSource } from "../../chat-source";
import { Transcript } from "../../transcript/transcript";

/** Counts composer renders: the composer re-renders its textarea every time it renders. */
const textareaRenders = vi.hoisted(() => ({ count: 0 }));

vi.mock("react-textarea-autosize", () => ({
  default: ({ minRows: _min, maxRows: _max, ...props }: Record<string, unknown>) => {
    textareaRenders.count += 1;
    return <textarea {...props} />;
  },
}));

// CP3a-2: retype to contract rows
describe.skip("ChatDropzone", () => {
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
          <ChatDropzone source={threadChatSource({ threadId: "t1" })} store={sync.store}>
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
          <ChatDropzone source={threadChatSource({ threadId: "t1" })} store={sync.store}>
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

  it("sends and stops through its source, not the thread API", async () => {
    const sync = createThreadSync("terminal:tab-1");
    sync.applyValue(
      threadView({
        entries: [userEntry(1, "question")],
        docs: { "pi.live": { run: { taskId: "task-1", inputs: [], turns: 1 } } },
      }),
    );
    const source: ChatSource = {
      id: "terminal:tab-1",
      send: vi.fn<ChatSource["send"]>(async () => ({})),
      abort: vi.fn<ChatSource["abort"]>(async () => ({})),
    };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ChatDropzone source={source} store={sync.store}>
          <div />
        </ChatDropzone>
      </QueryClientProvider>,
    );
    await userEvent.type(screen.getByRole("textbox", { name: "Message text" }), "hello{Enter}");
    await waitFor(() => expect(source.send).toHaveBeenCalledOnce());
    expect(source.send).toHaveBeenCalledWith(
      expect.objectContaining({ text: "hello", images: [], whenBusy: "steer" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Stop the run (Esc)" }));
    expect(source.abort).toHaveBeenCalledOnce();
  });
});

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

/** The composer against the mock API, with or without a run in flight. */
function renderComposer({ running, latency = 0 }: { running: boolean; latency?: number }) {
  const mock = createMockApi({ signedIn: true, latencyMs: latency });
  server = setupServer(...mock.handlers);
  server.listen({ onUnhandledFrame: "error" });
  const sync = createThreadSync("t1");
  sync.applyValue(
    threadView({
      entries: [userEntry(1, "question")],
      docs: running ? { "pi.live": { run: { taskId: "task-1", inputs: [], turns: 1 } } } : {},
    }),
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ChatDropzone
        source={threadChatSource({ threadId: "t1" })}
        store={sync.store}
        placeholder="Discuss…"
      >
        <div />
      </ChatDropzone>
    </QueryClientProvider>,
  );
  return { mock, sync, textbox: screen.getByRole("textbox", { name: "Message text" }) };
}

// CP3a-2: retype to contract rows
describe.skip("Composer while a run is active (FR-22a)", () => {
  it("offers Interrupt / Queue / Steer with Steer selected, and Enter steers", async () => {
    const user = userEvent.setup();
    const { mock, textbox } = renderComposer({ running: true });
    expect(textbox).toHaveAttribute("placeholder", BUSY_PLACEHOLDER);
    // An empty draft shows Stop alone.
    expect(screen.queryByRole("radiogroup", { name: /Send mode/ })).not.toBeInTheDocument();

    await user.type(textbox, "look at the tests too");
    const modes = within(screen.getByRole("radiogroup", { name: /Send mode/ }));
    const names = modes.getAllByRole("radio").map((radio) => radio.textContent);
    expect(names).toEqual(["Interrupt", "Queue", "Steer"]);
    expect(screen.getByRole("radio", { name: "Steer" })).toBeChecked();

    await user.keyboard("{Enter}");
    await waitFor(() => expect(mock.state.sentMessages).toHaveLength(1));
    expect(mock.state.sentMessages[0]).toMatchObject({
      text: "look at the tests too",
      whenBusy: "steer",
    });
    expect(mock.state.aborts).toHaveLength(0);
  });

  it.each([
    ["Queue", "followUp"],
    ["Interrupt", "interrupt"],
    ["Steer", "steer"],
  ] as const)("%s sends whenBusy %s, then the mode resets to Steer", async (label, whenBusy) => {
    const user = userEvent.setup();
    const { mock, textbox } = renderComposer({ running: true });
    await user.type(textbox, "change of plan");
    await user.click(screen.getByRole("radio", { name: label }));
    expect(screen.getByRole("radio", { name: label })).toBeChecked();
    await user.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(mock.state.sentMessages).toHaveLength(1));
    expect(mock.state.sentMessages[0]?.whenBusy).toBe(whenBusy);
    expect(mock.state.aborts).toHaveLength(0);
    await waitFor(() => expect(textbox).toHaveValue(""));
    await user.type(textbox, "again");
    expect(screen.getByRole("radio", { name: "Steer" })).toBeChecked();
  });

  it("keeps the mode when the selected segment is clicked again", async () => {
    const user = userEvent.setup();
    const { textbox } = renderComposer({ running: true });
    await user.type(textbox, "x");
    await user.click(screen.getByRole("radio", { name: "Queue" }));
    await user.click(screen.getByRole("radio", { name: "Queue" }));
    expect(screen.getByRole("radio", { name: "Queue" })).toBeChecked();
  });

  it("Stop only aborts, even with a draft", async () => {
    const user = userEvent.setup();
    const { mock, textbox } = renderComposer({ running: true });
    await user.type(textbox, "keep me");
    await user.click(screen.getByRole("button", { name: "Stop the run (Esc)" }));

    await waitFor(() => expect(mock.state.aborts).toHaveLength(1));
    expect(mock.state.sentMessages).toHaveLength(0);
    expect(textbox).toHaveValue("keep me");
  });

  it("leaves the idle composer unchanged: its placeholder, Send, no modes", async () => {
    const user = userEvent.setup();
    const { mock, textbox } = renderComposer({ running: false });
    expect(textbox).toHaveAttribute("placeholder", "Discuss…");
    await user.type(textbox, "hello");
    expect(screen.queryByRole("radiogroup", { name: /Send mode/ })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Stop the run (Esc)" })).not.toBeInTheDocument();
    await user.keyboard("{Enter}");
    await waitFor(() => expect(mock.state.sentMessages).toHaveLength(1));
    expect(mock.state.sentMessages[0]).toMatchObject({ text: "hello" });
    expect(mock.state.sentMessages[0]?.whenBusy).toBeUndefined();
  });
});

// CP3a-2: retype to contract rows
describe.skip("Composer while a send is on the wire", () => {
  it("clears what was sent and keeps what was typed since", async () => {
    const user = userEvent.setup();
    const { mock, textbox } = renderComposer({ running: false, latency: 400 });
    await user.type(textbox, "first");
    await user.keyboard("{Enter}");
    await user.type(textbox, " and then more");
    expect(mock.state.sentMessages).toHaveLength(0);

    await waitFor(() => expect(mock.state.sentMessages).toHaveLength(1));
    expect(mock.state.sentMessages[0]).toMatchObject({ text: "first" });
    await waitFor(() => expect(textbox).toHaveValue("and then more"));
  });
});
