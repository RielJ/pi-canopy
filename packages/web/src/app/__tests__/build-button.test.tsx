/**
 * Build from the composer (spec W7.1): Build sends the composed message in build mode and the
 * thread switches to build mode. On a phone the same action sits in ⋯ Thread actions.
 */
import { textPart } from "@/mocks/row-builder";
import { assistantEntry, threadView, userEntry } from "@/mocks/thread-fixtures";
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
    title: `Thread ${id}`,
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    messageCount: 2,
    status: { kind: "idle" },
    dependsOn: [],
    pulledFrom: [],
    settings: defaultRunSettingsView(),
    lastActivityAt: 1_700_000_000_000,
    ...overrides,
  };
}

const VIEW = threadView({
  entries: [
    userEntry(1, "Which router should we use?"),
    assistantEntry(2, { parts: [textPart("Two options.")], turnEnd: true }),
  ],
});

async function openThread(threads: ChatListItem[], threadId = ROOT, ready = "Two options.") {
  const app = renderApp({
    path: `/r/${ROOT}/t/${threadId}`,
    api: {
      signedIn: true,
      threads,
      threadViews: Object.fromEntries(threads.map((item) => [item.id, VIEW])),
    },
  });
  server = app.server;
  await screen.findByText(ready, { selector: "[data-row-key] *, section *" });
  const form = screen.getByRole("form", { name: "Message" });
  const textbox = within(form).getByRole("textbox", { name: "Message text" });
  return { app, form, textbox };
}

describe("composer Build (W7.1)", () => {
  it("sends the typed message in build mode and switches the thread to Build", async () => {
    const user = userEvent.setup();
    const { app, form, textbox } = await openThread([thread(ROOT)]);
    await user.type(textbox, "Wire the router");
    await user.click(within(form).getByRole("button", { name: "Build" }));

    await waitFor(() => expect(app.mock.state.sentMessages).toHaveLength(1));
    expect(app.mock.state.sentMessages[0]).toEqual({
      threadId: ROOT,
      text: "Wire the router",
      mode: "build",
      requestId: expect.any(String),
    });
    expect(await screen.findByRole("button", { name: "Run settings: Build" })).toBeVisible();
    await waitFor(() => expect(textbox).toHaveValue(""));
  });

  it("with an empty composer sends Start. in build mode", async () => {
    const user = userEvent.setup();
    const { app, form } = await openThread([thread(ROOT)]);
    await user.click(within(form).getByRole("button", { name: "Build" }));
    await waitFor(() => expect(app.mock.state.sentMessages).toHaveLength(1));
    expect(app.mock.state.sentMessages[0]).toMatchObject({ text: "Start.", mode: "build" });
  });

  it("is disabled while a send is in flight", async () => {
    const user = userEvent.setup();
    const app = renderApp({
      path: `/r/${ROOT}/t/${ROOT}`,
      api: {
        signedIn: true,
        // Off the queue, so the send runs at once and the composer keeps its Build button.
        threads: [
          thread(ROOT, { settings: { ...defaultRunSettingsView(), buildExecution: "off_queue" } }),
        ],
        threadViews: { [ROOT]: VIEW },
        latencyMs: 200,
      },
    });
    server = app.server;
    await screen.findByText("Two options.", { selector: "[data-row-key] *" });
    const form = screen.getByRole("form", { name: "Message" });
    await user.type(within(form).getByRole("textbox", { name: "Message text" }), "Go");
    const build = within(form).getByRole("button", { name: "Build" });
    await user.click(build);
    expect(build).toBeDisabled();
    // Sent: the thread is in build mode, so the primary button builds and the extra Build goes.
    await waitFor(() =>
      expect(within(form).getByRole("button", { name: "Build" })).toHaveAttribute("type", "submit"),
    );
    expect(within(form).getAllByRole("button", { name: "Build" })).toHaveLength(1);
    expect(app.mock.state.sentMessages).toHaveLength(1);
  });

  it("on a build thread the primary button is Build, and sends with no mode so it keeps building", async () => {
    const user = userEvent.setup();
    const { app, form, textbox } = await openThread([thread(ROOT, { mode: "build" })]);
    expect(within(form).queryByRole("button", { name: "Send" })).not.toBeInTheDocument();
    const build = within(form).getByRole("button", { name: "Build" });
    expect(build).toHaveAttribute("type", "submit");

    await user.type(textbox, "Continue{Enter}");
    await waitFor(() => expect(app.mock.state.sentMessages).toHaveLength(1));
    // No `mode`: the server runs it in the thread's mode (build).
    expect(app.mock.state.sentMessages[0]).toEqual({
      threadId: ROOT,
      text: "Continue",
      requestId: expect.any(String),
    });
  });

  it("asks Start anyway on a waiting draft and keeps build mode on the resend", async () => {
    const user = userEvent.setup();
    const branch = thread(BRANCH, {
      lifecycle: "draft",
      status: { kind: "waiting_on_sibling" },
      brief: "Goal: define the table.",
      messageCount: 0,
    });
    const { app, form } = await openThread(
      [thread(ROOT), branch],
      BRANCH,
      "Goal: define the table.",
    );
    await user.click(within(form).getByRole("button", { name: "Build" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Start anyway?" });
    await user.click(within(dialog).getByRole("button", { name: "Start anyway" }));

    await waitFor(() => expect(app.mock.state.sentMessages).toHaveLength(2));
    const [refused, started] = app.mock.state.sentMessages;
    expect(refused).toMatchObject({ mode: "build" });
    expect(started).toMatchObject({
      mode: "build",
      startAnyway: true,
      requestId: refused!.requestId,
    });
  });

  it("is in ⋯ Thread actions too (the phone layout), sending the draft in build mode", async () => {
    const user = userEvent.setup();
    const { app, textbox } = await openThread([thread(ROOT)]);
    await user.type(textbox, "Ship it");
    await user.click(screen.getByRole("button", { name: "Thread actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Build" }));

    await waitFor(() => expect(app.mock.state.sentMessages).toHaveLength(1));
    expect(app.mock.state.sentMessages[0]).toMatchObject({ text: "Ship it", mode: "build" });
  });
});
