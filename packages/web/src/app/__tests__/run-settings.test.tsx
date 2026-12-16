// @ts-nocheck CP3a-2d: convert to contract rows
import { assistantEntry, assistantMessage, threadView, userEntry } from "@/mocks/thread-fixtures";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { renderApp } from "../render-app";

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

async function openThread(threadId = ROOT, rootOverrides: Partial<ChatListItem> = {}) {
  const threads = [thread(ROOT, rootOverrides), thread("t-a", { title: "Branch A" })];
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
    // Not idle, so Build stays a plain Save.
    const app = await openThread(ROOT, { status: { kind: "needs_you", cause: "ask_user" } });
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

  it("turns Save into Start build on an idle thread, which saves and sends Start. in build mode", async () => {
    const app = await openThread();
    const { panel } = await openFromChip();
    await userEvent.click(within(panel).getByRole("radio", { name: "Build" }));
    expect(within(panel).queryByRole("button", { name: "Save" })).toBeNull();
    await userEvent.click(within(panel).getByRole("radio", { name: "Off-queue" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Start build" }));

    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // The send switches the mode, so the PATCH carries only the settings.
    expect(app.mock.state.patches).toEqual([
      { threadId: ROOT, settings: { buildExecution: "off_queue" }, requestId: expect.any(String) },
    ]);
    expect(app.mock.state.sentMessages).toEqual([
      { threadId: ROOT, text: "Start.", mode: "build", requestId: expect.any(String) },
    ]);
    expect(await screen.findByRole("button", { name: "Run settings: Build" })).toBeVisible();
  });

  it("starts a build with no PATCH when only the phase changed", async () => {
    const app = await openThread();
    const { panel } = await openFromChip();
    await userEvent.click(within(panel).getByRole("radio", { name: "Build" }));
    await userEvent.click(within(panel).getByRole("button", { name: "Start build" }));
    await waitFor(() => expect(app.mock.state.sentMessages).toHaveLength(1));
    expect(app.mock.state.patches).toEqual([]);
  });

  it("offers Start build on an idle thread already in Build with nothing changed", async () => {
    await openThread(ROOT, { mode: "build" });
    await userEvent.click(await screen.findByRole("button", { name: "Run settings: Build" }));
    const panel = await screen.findByRole("dialog", { name: "Run settings" });
    expect(within(panel).getByRole("button", { name: "Start build" })).toBeEnabled();
  });

  it("returns focus to the chip on Esc", async () => {
    await openThread();
    const { chip } = await openFromChip();
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(chip).toHaveFocus();
  });

  it("opens from ⋯ and saves the Advanced instructions; the model is not in the panel", async () => {
    const app = await openThread();
    await userEvent.click(screen.getByRole("button", { name: "Thread actions" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: "Run settings" }));
    const panel = await screen.findByRole("dialog", { name: "Run settings" });

    await userEvent.click(within(panel).getByRole("button", { name: "Advanced" }));
    expect(within(panel).queryByRole("combobox", { name: "Model" })).toBeNull();
    expect(within(panel).queryByRole("combobox", { name: "Thinking level" })).toBeNull();
    await userEvent.type(within(panel).getByLabelText("Extra instructions"), "Be brief.");
    await userEvent.click(within(panel).getByRole("button", { name: "Save" }));

    await waitFor(() => expect(app.mock.state.patches).toHaveLength(1));
    expect(app.mock.state.patches[0]).toEqual(
      expect.objectContaining({ settings: { extraInstructions: "Be brief." } }),
    );
    expect(app.mock.state.patches[0]).not.toHaveProperty("mode");
  });

  it("changes the model from the composer chip (DR.6)", async () => {
    const app = await openThread();
    await userEvent.click(
      await screen.findByRole("button", { name: /^Model: .+\. Change model$/ }),
    );
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Gemini 3 Pro" }));
    await waitFor(() =>
      expect(app.mock.state.patches[0]).toMatchObject({
        settings: { model: { provider: "google", id: "gemini-3-pro" } },
      }),
    );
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
