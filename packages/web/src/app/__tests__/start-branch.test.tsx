/**
 * Work a branch (spec W5.1, W5.2): a draft branch page can be started with **Start** or a first
 * message; a branch waiting on a sibling asks "Start anyway?" and resends with `startAnyway`.
 */
import { threadView } from "@/mocks/thread-fixtures";
import type { ChatListItem } from "@/mocks/chat-list-item";
import { defaultRunSettingsView } from "@pi-canopy/shared/contract/settings/run-settings";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { renderApp } from "../render-app";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const ROOT = "root-1";
const BRANCH = "branch-1";

function thread(id: string, overrides: Partial<ChatListItem> = {}): ChatListItem {
  return {
    id,
    rootId: ROOT,
    parentId: id === ROOT ? null : ROOT,
    kind: id === ROOT ? "head" : "fork",
    title: id === ROOT ? "Web shell" : "Schema",
    mode: "discuss",
    lifecycle: id === ROOT ? "active" : "draft",
    archived: false,
    messageCount: 0,
    status: id === ROOT ? { kind: "idle" } : { kind: "ready" },
    brief: id === ROOT ? undefined : "Goal: define the table.",
    dependsOn: [],
    pulledFrom: [],
    settings: defaultRunSettingsView(),
    lastActivityAt: 1_700_000_000_000,
    ...overrides,
  };
}

async function openBranch(branch: ChatListItem) {
  const app = renderApp({
    path: `/r/${ROOT}/t/${branch.id}`,
    api: {
      signedIn: true,
      threads: [thread(ROOT), branch],
      threadViews: { [branch.id]: threadView({ entries: [] }) },
    },
  });
  server = app.server;
  await screen.findByRole("region", { name: "Brief" });
  const form = screen.getByRole("form", { name: "Message" });
  return { app, form };
}

/** The status chip in the chat's top bar. */
function headerChip(name: string) {
  return within(
    screen.getByRole("heading", { level: 1 }).closest<HTMLElement>("[data-top-bar]")!,
  ).findByText(name);
}

describe("Start a draft branch (W5.1)", () => {
  it("Start sends the first message, which activates the branch", async () => {
    const user = userEvent.setup();
    const { app, form } = await openBranch(thread(BRANCH));
    expect(await headerChip("Ready")).toBeVisible();
    expect(within(form).getByRole("textbox", { name: "Message text" })).toBeEnabled();

    await user.click(within(form).getByRole("button", { name: "Start" }));

    await waitFor(() => expect(app.mock.state.sentMessages).toHaveLength(1));
    expect(app.mock.state.sentMessages[0]).toMatchObject({ threadId: BRANCH });
    expect(app.mock.state.sentMessages[0]).not.toHaveProperty("startAnyway");
    // The list refetch after the send shows the branch started: no Ready chip, no Start. The brief
    // stays, since the transcript's first message only points to it.
    expect(await headerChip("Idle")).toBeVisible();
    expect(within(form).queryByRole("button", { name: "Start" })).toBeNull();
    expect(screen.getByRole("region", { name: "Brief" })).toBeVisible();
  });

  it("a typed first message is sent as is and activates the branch", async () => {
    const user = userEvent.setup();
    const { app, form } = await openBranch(thread(BRANCH));
    const textbox = within(form).getByRole("textbox", { name: "Message text" });

    await user.type(textbox, "Use Postgres");
    expect(within(form).queryByRole("button", { name: "Start" })).toBeNull();
    await user.click(within(form).getByRole("button", { name: "Send" }));

    await waitFor(() => expect(app.mock.state.sentMessages).toHaveLength(1));
    expect(app.mock.state.sentMessages[0]).toMatchObject({
      threadId: BRANCH,
      text: "Use Postgres",
    });
    expect(await headerChip("Idle")).toBeVisible();
  });

  it("has no Start while a side quest's brief is still being written", async () => {
    const app = renderApp({
      path: `/r/${ROOT}/t/${BRANCH}`,
      api: {
        signedIn: true,
        threads: [thread(ROOT), thread(BRANCH, { kind: "side_quest", brief: undefined })],
        threadViews: { [BRANCH]: threadView({ entries: [] }) },
      },
    });
    server = app.server;
    await screen.findByText(/is writing the brief/);
    const form = screen.getByRole("form", { name: "Message" });
    expect(within(form).queryByRole("button", { name: "Start" })).toBeNull();
    expect(within(form).getByRole("textbox", { name: "Message text" })).toBeEnabled();
  });
});

describe("Start anyway (W5.2)", () => {
  const waiting = () => thread(BRANCH, { status: { kind: "waiting_on_sibling" } });

  it("Start asks for confirmation, then resends the same request with startAnyway", async () => {
    const user = userEvent.setup();
    const { app, form } = await openBranch(waiting());

    await user.click(within(form).getByRole("button", { name: "Start" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Start anyway?" });
    expect(within(dialog).getByText("1 dependency isn't Done.", { exact: false })).toBeVisible();
    expect(app.mock.state.sentMessages).toHaveLength(1);
    expect(within(form).queryByRole("alert")).toBeNull();

    await user.click(within(dialog).getByRole("button", { name: "Start anyway" }));
    await waitFor(() => expect(app.mock.state.sentMessages).toHaveLength(2));
    const [refused, started] = app.mock.state.sentMessages;
    expect(started).toMatchObject({ startAnyway: true, requestId: refused!.requestId });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    // The dialog has no trigger to return to; focus goes back to the composer, not <body>.
    expect(within(form).getByRole("textbox", { name: "Message text" })).toHaveFocus();
    expect(await headerChip("Idle")).toBeVisible();
  });

  it("a typed message asks too; Cancel sends nothing more and keeps the draft", async () => {
    const user = userEvent.setup();
    const { app, form } = await openBranch(waiting());
    const textbox = within(form).getByRole("textbox", { name: "Message text" });

    await user.type(textbox, "Go ahead{Enter}");
    const dialog = await screen.findByRole("alertdialog", { name: "Start anyway?" });
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(app.mock.state.sentMessages).toHaveLength(1);
    expect(textbox).toHaveValue("Go ahead");
    expect(textbox).toHaveFocus();
    expect(within(form).queryByRole("alert")).toBeNull();
    expect(await headerChip("Waiting on sibling")).toBeVisible();
  });
});
