import { inProject, renderApp } from "@/app/render-app";
import { MOCK_PROJECT_ID } from "@/mocks/projects-mock";
import { mockTerminalTab } from "@/mocks/terminal-mock";
import { assistantEntry, assistantMessage, threadView, userEntry } from "@/mocks/thread-fixtures";
import { terminalThreadId } from "@pi-canopy/shared/terminal/terminal-api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import "@/app/terminal-route";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const TAB = mockTerminalTab(1, { projectId: MOCK_PROJECT_ID, title: "Fix the flaky test" });

function inTranscript(text: string | RegExp) {
  return screen.findByText(text, { selector: "[data-row-key] *" });
}

describe("Terminal page", () => {
  it("renders a tab's transcript, sends a prompt, and streams pi's reply", async () => {
    const user = userEvent.setup();
    const app = renderApp({
      path: inProject(`/terminal/${TAB.id}`),
      api: {
        signedIn: true,
        terminalTabs: [TAB],
        threadViews: {
          [terminalThreadId(TAB.id)]: threadView({
            entries: [
              userEntry(1, "why does it fail?"),
              assistantEntry(
                2,
                assistantMessage({ content: [{ type: "text", text: "A race on the port." }] }),
              ),
            ],
          }),
        },
        fakeReplies: { stepMs: 0 },
      },
    });
    server = app.server;
    await inTranscript("A race on the port.");
    expect(screen.getByText("project")).toHaveAttribute(
      "class",
      expect.stringContaining("font-mono"),
    );

    const textbox = screen.getByRole("textbox", { name: "Message text" });
    await user.type(textbox, "fix it{Enter}");
    await inTranscript("fix it");
    await inTranscript(/canned reply/);
    expect(app.mock.state.terminalSends).toEqual([
      expect.objectContaining({ tabId: TAB.id, mode: "prompt", text: "fix it" }),
    ]);
    // Nothing went to the thread API.
    expect(app.mock.state.sentMessages).toEqual([]);
  });

  it("is a main nav entry and opens the most recent tab", async () => {
    const older = mockTerminalTab(2, { projectId: MOCK_PROJECT_ID, title: "Older" });
    const app = renderApp({
      path: inProject("/chats"),
      api: { signedIn: true, terminalTabs: [{ ...older, lastActiveAt: 1 }, TAB] },
    });
    server = app.server;
    const user = userEvent.setup();
    const nav = await screen.findByRole("navigation", { name: "Main" });
    await user.click(within(nav).getByRole("link", { name: "Terminal" }));
    await waitFor(() =>
      expect(app.router.state.location.pathname).toBe(inProject(`/terminal/${TAB.id}`)),
    );
    const tabs = await screen.findByRole("navigation", { name: "Terminal tabs" });
    expect(within(tabs).getByRole("link", { name: "Fix the flaky test" })).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(within(nav).getByRole("link", { name: "Terminal" })).toHaveAttribute(
      "aria-current",
      "page",
    );
  });

  it("offers a new tab when none is open, and opens it", async () => {
    const app = renderApp({ path: inProject("/terminal"), api: { signedIn: true } });
    server = app.server;
    const user = userEvent.setup();
    await screen.findByText("No tabs open");
    // The header's + opens one too; this is the empty state's button.
    await user.click(within(screen.getByRole("main")).getByRole("button", { name: "New tab" }));
    await screen.findByRole("textbox", { name: "Message text" });
    const [tab] = app.mock.state.terminalTabs;
    expect(app.router.state.location.pathname).toBe(inProject(`/terminal/${tab?.id}`));
  });

  it("closes a tab and moves to the one left", async () => {
    const other = mockTerminalTab(2, { projectId: MOCK_PROJECT_ID, title: "Other" });
    const app = renderApp({
      path: inProject(`/terminal/${TAB.id}`),
      api: { signedIn: true, terminalTabs: [other, TAB] },
    });
    server = app.server;
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Close Fix the flaky test" }));
    await waitFor(() =>
      expect(app.router.state.location.pathname).toBe(inProject(`/terminal/${other.id}`)),
    );
    const tabs = screen.getByRole("navigation", { name: "Terminal tabs" });
    expect(within(tabs).queryByText("Fix the flaky test")).toBeNull();
  });
});
