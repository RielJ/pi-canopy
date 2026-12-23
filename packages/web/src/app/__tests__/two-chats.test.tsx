/**
 * PA-2, PA-3: the chat page is safe to show twice. The thread route is replaced by two chats side
 * by side, each in its own pane; a press inside one gives it the focus.
 */
import { ChatPage } from "@/features/chat/chat-page";
import { PaneContext } from "@/features/panes/pane";
import { idleComposer } from "@/mocks/row-builder";
import { threadView, TINY_PNG, userEntry } from "@/mocks/thread-fixtures";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { renderApp } from "../render-app";

const LEFT = "thread-1";
const RIGHT = "thread-2";

function TwoChats() {
  const [focused, setFocused] = useState(LEFT);
  return [LEFT, RIGHT].map((id) => (
    <div key={id} data-testid={id} onPointerDownCapture={() => setFocused(id)}>
      <PaneContext value={{ rootId: id, focused: focused === id }}>
        <ChatPage threadId={id} besideSessions />
      </PaneContext>
    </div>
  ));
}

vi.mock("../thread-route", () => ({ ThreadRoute: TwoChats }));

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

async function openBoth() {
  const running = (text: string) =>
    threadView({ entries: [userEntry(1, text)], composer: idleComposer({ running: true }) });
  const app = renderApp({
    path: `/r/${LEFT}/t/${LEFT}`,
    api: { signedIn: true, threadViews: { [LEFT]: running("left"), [RIGHT]: running("right") } },
  });
  server = app.server;
  const pane = async (id: string) => {
    const scope = within(await screen.findByTestId(id));
    await scope.findByRole("button", { name: "Stop the run (Esc)" });
    return { scope, textbox: scope.getByRole("textbox", { name: "Message text" }) };
  };
  return { app, left: await pane(LEFT), right: await pane(RIGHT) };
}

it("stops only the focused chat's run with Esc", async () => {
  const user = userEvent.setup();
  const { app, left, right } = await openBoth();
  const aborted = () => app.mock.state.aborts.map(({ threadId }) => threadId);

  await user.click(right.textbox);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(aborted()).toEqual([RIGHT]));

  await user.click(left.textbox);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(aborted()).toEqual([RIGHT, LEFT]));
});

it("gives a pasted image and a draft to one chat only", async () => {
  const user = userEvent.setup();
  const { left, right } = await openBoth();
  const bytes = Uint8Array.from(atob(TINY_PNG), (char) => char.charCodeAt(0));
  const file = new File([bytes], "one.png", { type: "image/png" });

  await user.type(right.textbox, "only here");
  fireEvent.paste(right.textbox, {
    clipboardData: {
      files: [file],
      types: ["Files"],
      items: [{ kind: "file", type: file.type, getAsFile: () => file }],
    },
  });
  await right.scope.findByRole("list", { name: "Attached images" });
  expect(right.textbox).toHaveValue("only here");
  expect(left.scope.queryByRole("list", { name: "Attached images" })).toBeNull();
  expect(left.textbox).toHaveValue("");
});

it("repeats no element id", async () => {
  await openBoth();
  const ids = [...document.querySelectorAll("[id]")].map(({ id }) => id);
  expect(ids.filter((id, index) => ids.indexOf(id) !== index)).toEqual([]);
});
