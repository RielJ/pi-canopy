import { assistantEntry, assistantMessage, threadView, userEntry } from "@/mocks/thread-fixtures";
import { defaultRunSettingsView, type ChatListItem } from "@pi-canopy/shared";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { renderApp } from "./render-app";

// Radix Select uses pointer capture and Radix Checkbox measures itself; jsdom has neither.
beforeAll(() => {
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => {};
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterAll(() => vi.unstubAllGlobals());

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
    settings: {
      ...defaultRunSettingsView(),
      model: { provider: "anthropic", id: "claude-opus-4-5" },
    },
    lastActivityAt: 1_700_000_000_000,
    ...overrides,
  };
}

const VIEW = threadView({
  entries: [
    userEntry(1, "Which router should we use?"),
    assistantEntry(2, assistantMessage({ content: [{ type: "text", text: "Two options." }] })),
  ],
});

async function openThread(threadId = ROOT) {
  const threads = [thread(ROOT), thread("t-a", { title: "Branch A" })];
  const app = renderApp({
    path: `/r/${ROOT}/t/${threadId}`,
    api: {
      signedIn: true,
      threads,
      threadViews: Object.fromEntries(threads.map((item) => [item.id, VIEW])),
    },
  });
  server = app.server;
  await screen.findByText("Two options.", { selector: "[data-row-key] *" });
  return app;
}

async function openFromChip() {
  const chip = await screen.findByRole("button", { name: "Run settings: Discuss" });
  await waitFor(() => expect(chip).toBeEnabled());
  await userEvent.click(chip);
  return { chip, panel: await screen.findByRole("dialog", { name: "Run settings" }) };
}

describe("run settings", () => {
  it("opens from the mode chip with Save disabled until something changes", async () => {
    await openThread();
    const { panel } = await openFromChip();
    expect(within(panel).getByRole("radio", { name: "Discuss" })).toBeChecked();
    expect(within(panel).getByRole("radio", { name: "Queued" })).toBeChecked();
    expect(within(panel).getByRole("button", { name: "Save" })).toBeDisabled();
  });

  it("saves only what changed and shows the new mode on the chip", async () => {
    const app = await openThread();
    const { panel } = await openFromChip();
    await userEvent.click(within(panel).getByRole("radio", { name: "Build" }));
    await userEvent.click(within(panel).getByRole("radio", { name: "Off-queue" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(app.mock.state.patches).toEqual([
      {
        threadId: ROOT,
        mode: "build",
        settings: { buildExecution: "off_queue" },
        requestId: expect.any(String),
      },
    ]);
    expect(await screen.findByRole("button", { name: "Run settings: Build" })).toBeVisible();
  });

  it("returns focus to the chip on Esc", async () => {
    await openThread();
    const { chip } = await openFromChip();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(chip).toHaveFocus();
  });

  it("opens from ⋯ and saves the Advanced model, thinking level and instructions", async () => {
    const app = await openThread();
    await userEvent.click(screen.getByRole("button", { name: "Thread actions" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Run settings" }));
    const panel = await screen.findByRole("dialog", { name: "Run settings" });

    await userEvent.click(within(panel).getByRole("button", { name: "Advanced" }));
    await userEvent.click(within(panel).getByRole("combobox", { name: "Model" }));
    await userEvent.click(await screen.findByRole("option", { name: "Gemini 3 Pro" }));
    await userEvent.click(within(panel).getByRole("combobox", { name: "Thinking level" }));
    await userEvent.click(await screen.findByRole("option", { name: "High" }));
    await userEvent.type(within(panel).getByLabelText("Extra instructions"), "Be brief.");
    await userEvent.click(within(panel).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(app.mock.state.patches).toHaveLength(1));
    expect(app.mock.state.patches[0]).toMatchObject({
      settings: {
        model: { provider: "google", id: "gemini-3-pro" },
        thinkingLevel: "high",
        extraInstructions: "Be brief.",
      },
    });
    expect(app.mock.state.patches[0]).not.toHaveProperty("mode");
  });

  it("offers auto-complete on a branch only", async () => {
    await openThread();
    const { panel } = await openFromChip();
    expect(within(panel).queryByLabelText(/Auto-complete/)).toBeNull();
  });

  it("saves auto-complete on a branch", async () => {
    const app = await openThread("t-a");
    const { panel } = await openFromChip();
    await userEvent.click(within(panel).getByLabelText(/Auto-complete branch/));
    await userEvent.click(within(panel).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(app.mock.state.patches[0]).toMatchObject({
        threadId: "t-a",
        settings: { autoComplete: true },
      }),
    );
  });
});
