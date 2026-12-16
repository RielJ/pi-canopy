/**
 * The queued build message (spec W7.2): while a build waits for a worktree, the chat shows it as a
 * dimmed user bubble with its queue place and Cancel. It hands over to the real first message when
 * the run starts, and Cancel removes it.
 */
import { type ThreadView, threadView, userEntry } from "@/mocks/thread-fixtures";
import type { ChatListItem } from "@/mocks/chat-list-item";
import { defaultRunSettingsView } from "@pi-canopy/shared/contract/settings/run-settings";
import { act, screen, waitFor, within } from "@testing-library/react";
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
const QUEUE_LINE = /Starts when a worktree is free/;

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
    messageCount: 0,
    status: { kind: "idle" },
    dependsOn: [],
    pulledFrom: [],
    settings: defaultRunSettingsView(),
    lastActivityAt: 1_700_000_000_000,
    ...overrides,
  };
}

async function openThread(threads: ChatListItem[], views: Record<string, ThreadView>) {
  const app = renderApp({
    path: `/r/${ROOT}/t/${BRANCH}`,
    api: { signedIn: true, threads, threadViews: views },
  });
  server = app.server;
  const form = await screen.findByRole("form", { name: "Message" });
  return { app, form };
}

const EMPTY = threadView({ entries: [] });

/** The transcript's empty line; the outline sidebar has its own. */
function emptyLines() {
  return screen
    .queryAllByText("No messages yet.")
    .filter((element) => element.closest('nav[aria-label="Outline"]') === null);
}

function bubbles(text: string) {
  return screen.queryAllByText(text, { selector: "[data-role='queued-build'] *" });
}

describe("queued build bubble (W7.2)", () => {
  it("shows a Build send as a queued bubble instead of No messages yet", async () => {
    const user = userEvent.setup();
    const { form } = await openThread([thread(ROOT), thread(BRANCH)], {
      [ROOT]: EMPTY,
      [BRANCH]: EMPTY,
    });
    await waitFor(() => expect(emptyLines()).toHaveLength(1));
    await user.type(within(form).getByRole("textbox", { name: "Message text" }), "Wire it");
    await user.click(within(form).getByRole("button", { name: "Build" }));

    expect(await screen.findByText(/Queued #1 · Starts when a worktree is free/)).toBeVisible();
    expect(bubbles("Wire it")).toHaveLength(1);
    expect(emptyLines()).toHaveLength(0);
  });

  it("becomes the first message when the run starts, without a duplicate", async () => {
    const queued = thread(BRANCH, {
      mode: "build",
      status: { kind: "queued", position: 2 },
      queuedMessage: { text: "Build the list", imageCount: 1 },
    });
    const { app } = await openThread([thread(ROOT), queued], { [ROOT]: EMPTY, [BRANCH]: EMPTY });
    expect(await screen.findByText(/Queued #2 · Starts when a worktree is free/)).toBeVisible();
    expect(screen.getByText("1 image")).toBeVisible();
    app.mock.state.queuedBuilds.set(BRANCH, { text: "Build the list" });

    act(() => app.mock.startQueuedBuild(BRANCH));

    await screen.findByText("Build the list", { selector: "[data-role='user'] *" });
    expect(bubbles("Build the list")).toHaveLength(0);
    expect(screen.queryByText(QUEUE_LINE)).toBeNull();
    // The refetched list no longer carries the message, so the bubble stays gone.
    await waitFor(() =>
      expect(app.mock.state.threads.find((t) => t.id === BRANCH)?.queuedMessage).toBeUndefined(),
    );
    expect(
      screen.getAllByText("Build the list", { selector: "section [data-row-key] *" }),
    ).toHaveLength(1);
  });

  it("sits under the last message on a thread that has messages", async () => {
    const queued = thread(BRANCH, {
      mode: "build",
      status: { kind: "queued", position: 1 },
      queuedMessage: { text: "Try again", imageCount: 0 },
    });
    await openThread([thread(ROOT), queued], {
      [ROOT]: EMPTY,
      [BRANCH]: threadView({ entries: [userEntry(1, "First try")] }),
    });
    expect(await screen.findByText(QUEUE_LINE)).toBeVisible();
    expect(bubbles("Try again")).toHaveLength(1);
  });

  it("Cancel aborts the queued build and the bubble disappears", async () => {
    const user = userEvent.setup();
    const queued = thread(BRANCH, {
      mode: "build",
      status: { kind: "queued", position: 1 },
      queuedMessage: { text: "Build the list", imageCount: 0 },
    });
    const { app } = await openThread([thread(ROOT), queued], { [ROOT]: EMPTY, [BRANCH]: EMPTY });
    await screen.findByText(QUEUE_LINE);

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(screen.queryByText(QUEUE_LINE)).toBeNull());
    expect(app.mock.state.aborts).toEqual([{ threadId: BRANCH, requestId: expect.any(String) }]);
    expect(bubbles("Build the list")).toHaveLength(0);
    expect(emptyLines()).toHaveLength(1);
  });
});
