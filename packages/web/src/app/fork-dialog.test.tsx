import type { MockForkGroup } from "@/mocks/fork-mock";
import { assistantEntry, assistantMessage, threadView, userEntry } from "@/mocks/thread-fixtures";
import { defaultRunSettingsView, type ChatListItem } from "@pi-canopy/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { renderApp } from "./render-app";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const ROOT = "root-1";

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

function viewWith(inputTokens: number) {
  return threadView({
    entries: [
      userEntry(1, "Which router should we use?"),
      assistantEntry(
        2,
        assistantMessage({
          content: [{ type: "text", text: "Two options." }],
          usage: { input: inputTokens, output: 500 },
        }),
      ),
    ],
  });
}

async function openThread({
  threads = [thread(ROOT, { title: "Web shell" })],
  forkGroups = [],
  inputTokens = 4_000,
}: { threads?: ChatListItem[]; forkGroups?: MockForkGroup[]; inputTokens?: number } = {}) {
  const view = viewWith(inputTokens);
  const app = renderApp({
    path: `/r/${ROOT}/t/${ROOT}`,
    api: {
      signedIn: true,
      threads,
      forkGroups,
      threadViews: Object.fromEntries(threads.map((item) => [item.id, view])),
    },
  });
  server = app.server;
  await screen.findByText("Two options.", { selector: "[data-row-key] *" });
  return app;
}

async function openForkDialog() {
  // The ⋯ button waits for the thread list, like the dialog's run-settings defaults.
  await screen.findByRole("heading", { name: "Web shell" });
  await userEvent.click(screen.getByRole("button", { name: "Thread actions" }));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Fork conversation" }));
  return screen.findByRole("dialog", { name: "Fork conversation" });
}

describe("fork conversation dialog", () => {
  it("opens on Multi-branch and switches to Side quest", async () => {
    await openThread();
    const dialog = await openForkDialog();
    const multi = within(dialog).getByRole("tab", { name: "Multi-branch" });
    expect(multi).toHaveAttribute("aria-selected", "true");
    expect(within(dialog).getByRole("button", { name: "Manual draft" })).toBeEnabled();

    await userEvent.click(within(dialog).getByRole("tab", { name: "Side quest" }));
    expect(within(dialog).getByRole("button", { name: "Start side quest" })).toBeVisible();
    expect(within(dialog).queryByRole("button", { name: "Manual draft" })).toBeNull();
  });

  it("keeps Split with AI disabled", async () => {
    await openThread();
    const dialog = await openForkDialog();
    expect(within(dialog).getByRole("button", { name: "Split with AI" })).toBeDisabled();
  });

  it("titles a Manual draft from the hint's first line and sends the chosen execution", async () => {
    const app = await openThread();
    const dialog = await openForkDialog();
    await userEvent.type(
      within(dialog).getByLabelText(/split hint/),
      "Compare routers{Enter}Bundle size matters most",
    );
    await userEvent.click(within(dialog).getByRole("radio", { name: "Off-queue" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Manual draft" }));

    await waitFor(() => expect(app.mock.state.forkCalls).toHaveLength(1));
    expect(app.mock.state.forkCalls[0]?.body).toEqual({
      title: "Compare routers",
      execution: "off_queue",
      mode: "discuss",
      requestId: expect.any(String),
    });
    expect(app.mock.state.patches).toEqual([]);
  });

  it("titles a Manual draft without a hint Branch n, after the open group's branches", async () => {
    const app = await openThread({
      threads: [thread(ROOT, { title: "Web shell" }), thread("t-a"), thread("t-b")],
      forkGroups: [
        {
          id: "g1",
          parentId: ROOT,
          anchorEntryId: "2",
          state: "open",
          branchIds: ["t-a", "t-b"],
        },
      ],
    });
    const dialog = await openForkDialog();
    await userEvent.click(within(dialog).getByRole("button", { name: "Manual draft" }));
    await waitFor(() => expect(app.mock.state.forkCalls).toHaveLength(1));
    expect(app.mock.state.forkCalls[0]?.body).toMatchObject({ title: "Branch 3" });
  });

  it("sends Options' default mode on the fork, in exactly one request", async () => {
    const app = await openThread();
    const writes: string[] = [];
    app.server.events.on("request:start", ({ request }) => {
      if (request.method !== "GET")
        writes.push(`${request.method} ${new URL(request.url).pathname}`);
    });
    const dialog = await openForkDialog();
    await userEvent.click(within(dialog).getByRole("button", { name: "Options" }));
    expect(within(dialog).getByText(/inherits about 4\.5k tokens/)).toBeVisible();
    await userEvent.click(within(dialog).getByRole("radio", { name: "Build" }));
    await userEvent.click(within(dialog).getByRole("button", { name: "Manual draft" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(writes).toEqual([`POST /api/threads/${ROOT}/fork`]);
    expect(app.mock.state.forkCalls[0]?.body).toMatchObject({ title: "Branch 1", mode: "build" });
    expect(app.mock.state.patches).toEqual([]);
    expect(app.mock.state.threads.find((t) => t.title === "Branch 1")?.mode).toBe("build");
  });

  it("suggests a side quest when the fork inherits more than 60k tokens", async () => {
    await openThread({ inputTokens: 84_000 });
    const dialog = await openForkDialog();
    expect(within(dialog).getByText(/inherits about 85k tokens/)).toBeVisible();
    await userEvent.click(within(dialog).getByRole("button", { name: "Try a side quest instead" }));
    expect(within(dialog).getByRole("tab", { name: "Side quest" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("does not suggest a side quest for a light fork", async () => {
    await openThread();
    const dialog = await openForkDialog();
    expect(within(dialog).queryByRole("button", { name: "Try a side quest instead" })).toBeNull();
  });

  it("closes on Esc and returns focus to ⋯", async () => {
    await openThread();
    await openForkDialog();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("button", { name: "Thread actions" })).toHaveFocus();
  });
});
