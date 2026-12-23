/** `/` in a main session lists the commands of the pi it runs on; an agent's lists the skills. */
import { renderApp } from "@/app/render-app";
import type { ChatListItem } from "@/mocks/chat-list-item";
import { threadView } from "@/mocks/thread-fixtures";
import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, expect, it } from "vitest";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const HEAD = "root-1";
const AGENT = "agent-1";

function thread(id: string): ChatListItem {
  return {
    id,
    rootId: HEAD,
    parentId: id === HEAD ? null : HEAD,
    kind: id === HEAD ? "head" : "side_quest",
    title: id,
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    messageCount: 1,
    status: { kind: "idle" },
    dependsOn: [],
    pulledFrom: [],
    settings: defaultRunSettingsView(),
    lastActivityAt: 1_700_000_000_000,
  };
}

async function openChat(id: string) {
  const app = renderApp({
    path: `/r/${HEAD}/t/${id}`,
    api: {
      signedIn: true,
      threads: [thread(HEAD), thread(AGENT)],
      threadViews: { [id]: threadView({ entries: [] }) },
    },
  });
  server = app.server;
  const user = userEvent.setup();
  const textbox = await screen.findByRole("textbox", { name: "Message text" });
  await user.type(textbox, "/");
  return { ...app, user, textbox };
}

it("lists the session's commands and puts a pick in the draft", async () => {
  const { user, textbox } = await openChat(HEAD);
  const list = await screen.findByRole("listbox", { name: "Commands" });
  await within(list).findByRole("option", { name: /plan/ });
  expect(within(list).getByRole("option", { name: /skill:tdd/ })).toBeVisible();
  await user.type(textbox, "pla{Enter}");
  expect(textbox).toHaveValue("/plan ");
});

it("runs /model and /compact as controls", async () => {
  const { user, textbox, mock } = await openChat(HEAD);
  await screen.findByRole("option", { name: /compact/ });
  await user.type(textbox, "comp{Enter}");
  await waitFor(() => expect(mock.state.compacts).toEqual([HEAD]));
  expect(textbox).toHaveValue("");

  await user.type(textbox, "/mod{Enter}");
  expect(await screen.findByRole("menuitemradio", { name: /Claude Opus 5\.5/ })).toBeVisible();
  expect(textbox).toHaveValue("");
});

it("lists skills only in an agent's chat", async () => {
  await openChat(AGENT);
  expect(await screen.findByRole("listbox", { name: "Skills" })).toBeVisible();
});
