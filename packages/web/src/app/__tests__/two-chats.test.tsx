/**
 * Terminals' panes (sessions spec §5.7) with two chats side by side: a press or a `Ctrl-a` key moves
 * the focus, the URL follows it, and what only one chat should get goes to the focused one.
 */
import { splitPane, showContent } from "@/features/panes/layout";
import { saveLayout } from "@/features/panes/panes-storage";
import { idleComposer } from "@/mocks/row-builder";
import { threadView, TINY_PNG, userEntry } from "@/mocks/thread-fixtures";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { renderApp } from "../render-app";

const LEFT = "thread-1";
const RIGHT = "thread-2";
const PROJECT = "p-canopy";

const thread = (id: string) => ({ kind: "thread", rootId: id, threadId: id }) as const;

let server: SetupServer | undefined;

beforeEach(() => {
  // A wide screen: every min-width query matches.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("min-width"),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  // jsdom puts everything at 0,0, where the resize library would take each press for a separator's.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const isResizer = this.hasAttribute("data-separator") || this.hasAttribute("data-panel");
    return isResizer ? new DOMRect(5000, 5000, 1, 1) : new DOMRect();
  });
});

afterEach(() => {
  server?.close();
  server = undefined;
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const panes = () => [...document.querySelectorAll<HTMLElement>("[data-pane]")];
const focusedIndex = () => panes().findIndex((pane) => pane.dataset["pane"] === "focused");

async function openBoth() {
  const left = showContent(undefined, thread(LEFT));
  saveLayout(PROJECT, showContent(splitPane(left), thread(RIGHT)));
  const running = (text: string) =>
    threadView({ entries: [userEntry(1, text)], composer: idleComposer({ running: true }) });
  const app = renderApp({
    path: `/p/${PROJECT}/r/${LEFT}/t/${LEFT}`,
    api: { signedIn: true, threadViews: { [LEFT]: running("left"), [RIGHT]: running("right") } },
  });
  server = app.server;
  await waitFor(() => expect(panes()).toHaveLength(2));
  const pane = async (index: number) => {
    const box = panes()[index];
    if (box === undefined) throw new Error(`no pane ${index}`);
    const scope = within(box);
    await scope.findByRole("button", { name: "Stop the run (Esc)" });
    return { scope, textbox: scope.getByRole("textbox", { name: "Message text" }) };
  };
  return { app, left: await pane(0), right: await pane(1) };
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

it("moves, zooms and closes with the Ctrl-a keys, and keeps a draft through a zoom", async () => {
  const user = userEvent.setup();
  const { left, right } = await openBoth();
  await user.type(left.textbox, "half a thought");

  await user.keyboard("{Control>}a{/Control}l");
  await waitFor(() => expect(focusedIndex()).toBe(1));
  await waitFor(() => expect(right.textbox).toHaveFocus());

  await user.keyboard("{Control>}a{/Control}z");
  await waitFor(() => expect(left.textbox).not.toBeVisible());
  await user.keyboard("{Control>}a{/Control}z");
  await waitFor(() => expect(left.textbox).toBeVisible());
  expect(left.textbox).toHaveValue("half a thought");
  expect(right.textbox).toHaveValue("");

  await user.keyboard("{Control>}a{/Control}x");
  await waitFor(() => expect(panes()).toHaveLength(1));
  expect(left.textbox).toBeVisible();
});

it("opens a new session beside the chat with Split", async () => {
  const user = userEvent.setup();
  const { right } = await openBoth();
  await user.click(right.scope.getByRole("button", { name: "Pane actions" }));
  await user.click(await screen.findByRole("menuitem", { name: "Split" }));
  await screen.findByRole("heading", { name: "New session" });
  expect(panes()).toHaveLength(3);
  expect(focusedIndex()).toBe(2);
});
