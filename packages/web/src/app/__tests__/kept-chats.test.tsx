/**
 * Below lg the chats visited last stay mounted but hidden, so going back to one does not build it
 * again. jsdom has no `matchMedia`, so every test here runs at phone width.
 */
import { idleComposer } from "@/mocks/row-builder";
import { sampleData } from "@/mocks/fixtures";
import { threadView, userEntry } from "@/mocks/thread-fixtures";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, expect, it } from "vitest";
import { inProject, renderApp } from "../render-app";

const ROOT = "root-canopy";
/** The head and four of its agents: one more than stay mounted. */
const IDS = [ROOT, "t-router", "t-auth", "t-build-list", "t-theme"] as const;

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const pathOf = (id: string) => inProject(`/r/${ROOT}/t/${id}`);
const chats = () => [...document.querySelectorAll<HTMLElement>("[data-chat-pane]")];
const shown = () => {
  const visible = chats().filter((chat) => chat.checkVisibility?.() ?? isDisplayed(chat));
  expect(visible).toHaveLength(1);
  return visible[0]!;
};
function isDisplayed(element: HTMLElement | null): boolean {
  if (element === null) return true;
  return element.style.display !== "none" && isDisplayed(element.parentElement);
}

async function open() {
  const { roots, threads } = sampleData(Date.now());
  const app = renderApp({
    path: pathOf(ROOT),
    api: {
      signedIn: true,
      roots,
      threads,
      threadViews: Object.fromEntries(
        IDS.map((id) => [
          id,
          threadView({
            entries: [userEntry(1, `message of ${id}`)],
            composer: idleComposer({ running: true }),
          }),
        ]),
      ),
    },
  });
  server = app.server;
  const settle = (id: string) =>
    waitFor(() => expect(shown()).toHaveTextContent(`message of ${id}`));
  await settle(ROOT);
  return {
    app,
    visit: async (id: string) => {
      await act(() => app.router.navigate({ to: pathOf(id) }));
      await settle(id);
      return shown();
    },
    toList: async () => {
      await act(() => app.router.navigate({ to: inProject("/terminal") }));
      await screen.findByRole("navigation", { name: "Sessions" });
    },
    subscribed: () => app.mock.state.sockets.at(-1)?.subscribed ?? new Set(),
  };
}

const messageBox = (chat: HTMLElement) =>
  within(chat).getByRole("textbox", { name: "Message text", hidden: true });

it("shows the same chat again, first in the document, after the list and another chat", async () => {
  const { visit, toList } = await open();
  const first = await visit("t-router");
  await toList();
  expect(chats().every((chat) => !isDisplayed(chat))).toBe(true);
  await visit("t-auth");
  expect(await visit("t-router")).toBe(first);
  expect(chats()[0]).toBe(first);
});

it("keeps four chats", async () => {
  const { visit } = await open();
  const head = shown();
  for (const id of IDS.slice(1)) await visit(id);
  expect(chats()).toHaveLength(4);
  expect(head.isConnected).toBe(false);
});

it("leaves a hidden chat without live updates, keys or focus", async () => {
  const user = userEvent.setup();
  const { app, visit, subscribed } = await open();
  const head = shown();
  await user.click(messageBox(head));
  const agent = await visit("t-router");
  await waitFor(() => expect(subscribed()).toContain("t-router"));
  await waitFor(() => expect(subscribed()).not.toContain(ROOT));

  await within(agent).findByRole("button", { name: "Stop the run (Esc)" });
  await user.click(messageBox(agent));
  await user.keyboard("{Escape}");
  await waitFor(() =>
    expect(app.mock.state.aborts.map(({ threadId }) => threadId)).toEqual(["t-router"]),
  );
  expect(messageBox(head)).not.toBeVisible();
});

it.each(["the list", "another chat"])("closes a menu left open in a chat for %s", async (place) => {
  const user = userEvent.setup();
  const { visit, toList } = await open();
  const chat = await visit("t-router");
  await user.click(await within(chat).findByRole("button", { name: "Thread actions" }));
  expect(await screen.findByRole("menu")).toBeVisible();

  if (place === "the list") await toList();
  else await visit("t-auth");
  expect(await visit("t-router")).toBe(chat);
  expect(document.querySelector("[role=menu]")).toBeNull();
  expect(document.body.style.pointerEvents).not.toBe("none");
});

it("builds a likely next chat hidden: no live updates, no focus, and the same chat on a visit", async () => {
  const { visit, subscribed } = await open();
  const head = shown();
  const focused = document.activeElement;
  // The page loads the agent next to this one when it is idle, then builds its chat.
  const ahead = await waitFor(
    () => {
      const chat = chats().find((pane) => pane !== head);
      expect(chat).toHaveTextContent(/message of t-/);
      return chat!;
    },
    { timeout: 8_000 },
  );
  const id = /message of (t-[a-z-]+)/.exec(ahead.textContent)![1]!;
  expect(shown()).toBe(head);
  await waitFor(() => expect([...subscribed()]).toEqual([ROOT]));
  expect(document.activeElement).toBe(focused);

  expect(await visit(id)).toBe(ahead);
  await waitFor(() => expect(subscribed()).toContain(id));
});

it("lets go of a hidden chat whose thread is gone from the open ones", async () => {
  const { app, visit } = await open();
  const head = shown();
  await visit("t-router");
  await visit("t-auth");
  expect(chats()).toHaveLength(3);

  app.mock.state.threads = app.mock.state.threads.filter(({ id }) => id !== "t-router");
  await act(() => app.queryClient.invalidateQueries({ queryKey: ["tracker"] }));
  await waitFor(() => expect(chats()).toHaveLength(2));
  expect(chats()).toContain(head);
  expect(shown()).toHaveTextContent("message of t-auth");
});
