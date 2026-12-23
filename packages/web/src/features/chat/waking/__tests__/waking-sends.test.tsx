import { createThreadSync } from "@/features/sync/thread-store";
import { idleComposer } from "@/mocks/row-builder";
import { snapshotMessage, threadView, userEntry } from "@/mocks/thread-fixtures";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { VirtuosoMockContext } from "react-virtuoso";
import { describe, expect, it, vi } from "vitest";
import type { ChatSource, SendInput } from "../../chat-source";
import { ChatDropzone } from "../../composer/composer";
import { Transcript } from "../../transcript/transcript";
import { WakingBubbles } from "../waking-bubbles";
import { useWakingSends } from "../waking-sends";

/** A chat whose session sleeps, with "hello" in its transcript, and a server the test answers for. */
function sleepingChat(id: string) {
  const sync = createThreadSync(id);
  sync.applySnapshot(
    snapshotMessage(id, threadView({ entries: [userEntry(1, "hello")], composer: idleComposer() })),
  );
  type Answer = { resolve: () => void; reject: (error: Error) => void };
  const calls: { input: SendInput; answer: Answer }[] = [];
  const source: ChatSource = {
    id,
    send: (input) =>
      new Promise<void>((resolve, reject) => {
        calls.push({ input, answer: { resolve, reject } });
      }),
    abort: vi.fn<ChatSource["abort"]>(),
  };
  function Chat() {
    const waking = useWakingSends(source, sync.store);
    return (
      <ChatDropzone source={source} store={sync.store} wake={waking.send}>
        <Transcript
          sync={sync}
          waking={waking.sends.length === 0 ? undefined : <WakingBubbles sends={waking} />}
        />
      </ChatDropzone>
    );
  }
  const page = () => (
    <VirtuosoMockContext.Provider value={{ viewportHeight: 4000, itemHeight: 100 }}>
      <QueryClientProvider client={new QueryClient()}>
        <Chat />
      </QueryClientProvider>
    </VirtuosoMockContext.Provider>
  );
  const arrive = (seq: number, text: string) =>
    act(() =>
      sync.applyRows({ type: "thread.rows", id, upsert: [userEntry(seq, text)], remove: [] }),
    );
  const call = (index: number) => {
    const found = calls[index];
    if (found === undefined) throw new Error(`no send ${index}`);
    return found;
  };
  return { page, arrive, calls, call };
}

/** The list draws its rows a moment after the data, so a count of rows has to wait. */
const shows = (text: string, times: number) =>
  waitFor(() => expect(screen.getAllByText(text)).toHaveLength(times));

const box = () => screen.getByRole("textbox", { name: "Message text" });

describe("a message to a session that sleeps", () => {
  it("leaves the composer and shows as waking until the session has it", async () => {
    const user = userEvent.setup();
    const chat = sleepingChat("wake-1");
    render(chat.page());

    await user.type(box(), "add the fix{Enter}");
    expect(box()).toHaveValue("");
    expect(screen.getByText("add the fix")).toBeInTheDocument();
    expect(screen.getByText("Waking…")).toBeInTheDocument();

    act(() => chat.call(0).answer.resolve());
    await waitFor(() => expect(screen.queryByText("Waking…")).not.toBeInTheDocument());
  });

  it("shows the message once when its row arrives before the response", async () => {
    const user = userEvent.setup();
    const chat = sleepingChat("wake-2");
    render(chat.page());

    // The same words as an earlier message: that one must not count as this one.
    await user.type(box(), "hello{Enter}");
    await shows("hello", 2);
    expect(screen.getByText("Waking…")).toBeInTheDocument();
    chat.arrive(2, "hello");
    await shows("hello", 2);
    expect(screen.queryByText("Waking…")).not.toBeInTheDocument();
  });

  it("keeps a message that was not sent, and Retry sends the same one", async () => {
    const user = userEvent.setup();
    const chat = sleepingChat("wake-3");
    const { unmount } = render(chat.page());

    await user.type(box(), "add the fix{Enter}");
    act(() => chat.call(0).answer.reject(new Error("pi stopped.")));
    expect(await screen.findByRole("alert")).toHaveTextContent("Not sent. pi stopped.");

    // Leaving the chat does not lose it.
    unmount();
    render(chat.page());
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(screen.getByText("Waking…")).toBeInTheDocument();
    expect(screen.getAllByText("add the fix")).toHaveLength(1);
    expect(chat.call(1).input).toEqual(chat.call(0).input);

    act(() => chat.call(1).answer.resolve());
    await waitFor(() => expect(screen.queryByText("add the fix")).not.toBeInTheDocument());
  });

  it("keeps the one that failed when the same text was sent twice", async () => {
    const user = userEvent.setup();
    const chat = sleepingChat("wake-5");
    render(chat.page());

    await user.type(box(), "continue{Enter}");
    await user.type(box(), "continue{Enter}");
    chat.arrive(2, "continue");
    await shows("continue", 2);
    expect(screen.getAllByText("Waking…")).toHaveLength(1);

    // The row was the second message's: the first one never got there.
    act(() => chat.call(1).answer.resolve());
    act(() => chat.call(0).answer.reject(new Error("pi stopped.")));
    expect(await screen.findByRole("alert")).toHaveTextContent("Not sent. pi stopped.");
    await shows("continue", 2);
  });

  it("forgets a discarded message", async () => {
    const user = userEvent.setup();
    const chat = sleepingChat("wake-4");
    render(chat.page());

    await user.type(box(), "never mind{Enter}");
    act(() => chat.call(0).answer.reject(new Error("pi stopped.")));
    await user.click(await screen.findByRole("button", { name: "Discard" }));
    expect(screen.queryByText("never mind")).not.toBeInTheDocument();
    expect(chat.calls).toHaveLength(1);
  });
});
