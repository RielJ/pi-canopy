import { inProject, renderApp } from "@/app/render-app";
import { MOCK_PROJECT_ID } from "@/mocks/projects-mock";
import { mockTerminalTab } from "@/mocks/terminal-mock";
import { textPart } from "@/mocks/row-builder";
import { assistantEntry, threadView, userEntry } from "@/mocks/thread-fixtures";
import { terminalThreadId } from "@pi-canopy/shared/terminal/terminal-tab";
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
              assistantEntry(2, { parts: [textPart("A race on the port.")], turnEnd: true }),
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

  it("switches the tab's model and thinking level", async () => {
    const app = renderApp({
      path: inProject(`/terminal/${TAB.id}`),
      api: { signedIn: true, terminalTabs: [TAB] },
    });
    server = app.server;
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: /^Model: .*Change model$/ }));
    await user.click(await screen.findByRole("menuitemradio", { name: /GPT 5\.6/ }));
    await waitFor(() =>
      expect(app.mock.state.terminalTabs[0]?.model).toEqual({ provider: "openai", id: "gpt-5.6" }),
    );
    // GPT 5.6 has no reasoning, so pi drops thinking to off.
    expect(app.mock.state.terminalTabs[0]?.thinking).toBe("off");
  });

  it("lists pi's commands on / and runs /model as a control", async () => {
    const app = renderApp({
      path: inProject(`/terminal/${TAB.id}`),
      api: { signedIn: true, terminalTabs: [TAB] },
    });
    server = app.server;
    const user = userEvent.setup();
    const textbox = await screen.findByRole("textbox", { name: "Message text" });
    await user.type(textbox, "/");
    const list = await screen.findByRole("listbox", { name: "Commands" });
    await within(list).findByRole("option", { name: /plan/ });
    expect(within(list).getByRole("option", { name: /skill:tdd/ })).toBeVisible();

    await user.type(textbox, "mod{Enter}");
    expect(await screen.findByRole("menuitemradio", { name: /Claude Opus 5\.5/ })).toBeVisible();
    expect(textbox).toHaveValue("");
  });

  it("puts waiting cards in place of the composer, one at a time", async () => {
    const app = renderApp({
      path: inProject(`/terminal/${TAB.id}`),
      api: {
        signedIn: true,
        terminalTabs: [TAB],
        threadViews: {
          [terminalThreadId(TAB.id)]: threadView({
            entries: [],
            cards: [
              {
                kind: "prompt",
                key: "card:1",
                id: "1",
                origin: "harness",
                prompt: {
                  kind: "select",
                  title: "Which plan?",
                  options: [{ label: "Plan A" }, { label: "Plan B" }],
                  multiSelect: false,
                },
                createdAt: 1,
              },
              {
                kind: "prompt",
                key: "card:2",
                id: "2",
                origin: "harness",
                prompt: { kind: "confirm", title: "Push the branch?", message: "" },
                createdAt: 2,
              },
            ],
          }),
        },
      },
    });
    server = app.server;
    const user = userEvent.setup();
    const stepper = await screen.findByRole("region", { name: "Agent is waiting" });
    expect(within(stepper).getByText("· 1 of 2")).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Message text" })).toBeNull();

    // Skip sets the first aside; the second shows.
    await user.click(within(stepper).getByRole("button", { name: "Skip for now" }));
    expect(await within(stepper).findByText("Push the branch?")).toBeVisible();

    // Write instead brings the composer back with a hint; Review reopens the stepper.
    await user.click(within(stepper).getByRole("button", { name: "Write instead" }));
    await screen.findByRole("textbox", { name: "Message text" });
    expect(screen.getByText(/2 waiting on you/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Review" }));

    const again = await screen.findByRole("region", { name: "Agent is waiting" });
    await user.click(within(again).getByRole("button", { name: "Plan B" }));
    await waitFor(() =>
      expect(app.mock.state.cardAnswers).toEqual([
        { cardId: "1", answer: { kind: "select", choices: ["Plan B"] } },
      ]),
    );
    // The answered card leaves; the next one is now the only one.
    expect(await within(again).findByText("Push the branch?")).toBeVisible();
    expect(within(again).queryByText(/of 2/)).toBeNull();
  });

  describe("History", () => {
    const FREE = {
      resumeId: "free",
      firstMessage: "Rename the config loader",
      messageCount: 4,
      modifiedAt: Date.parse("2026-12-15T00:00:00.000Z"),
    };
    const HELD = {
      resumeId: "held",
      name: "Port the flaky test",
      firstMessage: "why does it fail?",
      messageCount: 12,
      modifiedAt: Date.parse("2026-12-14T00:00:00.000Z"),
      busy: { by: "harness", pid: 4242 },
    } as const;

    function renderHistory() {
      const app = renderApp({
        path: inProject(`/terminal/${TAB.id}`),
        api: { signedIn: true, terminalTabs: [TAB], terminalHistory: [FREE, HELD] },
      });
      server = app.server;
      return app;
    }

    async function openHistory() {
      const user = userEvent.setup();
      await user.click(await screen.findByRole("button", { name: "History" }));
      const list = await screen.findByRole("list", { name: "Past sessions" });
      return { user, list };
    }

    it("resumes a past session in a new tab, and switches to it the second time", async () => {
      const app = renderHistory();
      const { user, list } = await openHistory();
      expect(within(list).getByText(/pi in a terminal \(pid 4242\), read-only/)).toBeVisible();

      await user.click(within(list).getByRole("button", { name: /Rename the config loader/ }));
      const tabs = await screen.findByRole("navigation", { name: "Terminal tabs" });
      const opened = await within(tabs).findByRole("link", { name: "Rename the config loader" });
      expect(opened).toHaveAttribute("aria-current", "page");
      expect(app.mock.state.terminalTabs.at(-1)?.resumeId).toBe(FREE.resumeId);

      // Picking it again goes to the open tab instead of opening a second one.
      await user.click(within(tabs).getByRole("link", { name: "Fix the flaky test" }));
      const again = await openHistory();
      expect(within(again.list).getByText(/open in a tab/)).toBeVisible();
      await again.user.click(
        within(again.list).getByRole("button", { name: /Rename the config loader/ }),
      );
      await waitFor(() => expect(opened).toHaveAttribute("aria-current", "page"));
      expect(app.mock.state.terminalTabs).toHaveLength(2);
    });

    it("opens a session another pi holds read-only, and forks it into a writable tab", async () => {
      const app = renderHistory();
      const { user, list } = await openHistory();
      await user.click(within(list).getByRole("button", { name: /^Port the flaky test/ }));

      const notice = await screen.findByRole("status", { name: "" });
      expect(notice).toHaveTextContent(
        "Read-only. pi in a terminal (pid 4242) has this session open.",
      );
      expect(screen.queryByRole("textbox", { name: "Message text" })).toBeNull();

      await user.click(within(notice).getByRole("button", { name: "Fork into new tab" }));
      await screen.findByRole("textbox", { name: "Message text" });
      const fork = app.mock.state.terminalTabs.at(-1);
      expect(fork?.readOnly).toBeUndefined();
      expect(fork?.resumeId).not.toBe(HELD.resumeId);
      expect(app.mock.state.terminalTabs).toHaveLength(3);
    });

    it("opens from /resume", async () => {
      renderHistory();
      const user = userEvent.setup();
      const textbox = await screen.findByRole("textbox", { name: "Message text" });
      await user.type(textbox, "/resume");
      await user.click(await screen.findByRole("option", { name: /resume/ }));
      const list = await screen.findByRole("list", { name: "Past sessions" });
      expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    });
  });
});
