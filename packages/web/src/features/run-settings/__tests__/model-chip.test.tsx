import { Toaster } from "@/components/ui/sonner";
import { apiRequest } from "@/lib/api/client";
import { createMockApi, MOCK_MODELS } from "@/mocks/handlers";
import type { ModelsView } from "@pi-canopy/shared/contract/settings/models";
import type { ChatListItem } from "@pi-canopy/shared/api/views";
import { defaultRunSettingsView } from "@pi-canopy/shared/threads/run-settings";
import type { ThreadStatus } from "@pi-canopy/shared/threads/thread-status";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer, type SetupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { ModelChip } from "../model-chip";

// Radix menus measure themselves and Sonner reads the colour scheme; jsdom has neither.
beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterAll(() => vi.unstubAllGlobals());

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const ID = "root-1";

function thread(status: ThreadStatus): ChatListItem {
  return {
    id: ID,
    rootId: ID,
    parentId: null,
    kind: "head",
    title: "Router choice",
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    messageCount: 2,
    status,
    dependsOn: [],
    pulledFrom: [],
    settings: {
      ...defaultRunSettingsView(),
      model: { provider: "anthropic", id: "claude-opus-5-5" },
    },
    lastActivityAt: 1_700_000_000_000,
  };
}

/**
 * The chip fed from the thread list (`["threads"]`, which a PATCH invalidates), so it shows what
 * the server stored.
 */
function Harness() {
  const threads = useQuery({
    queryKey: ["threads", "test"],
    queryFn: ({ signal }) => apiRequest("listThreads", { query: {}, signal }),
  });
  const item = threads.data?.threads.find((t) => t.id === ID);
  return item === undefined ? null : <ModelChip thread={item} />;
}

async function renderChip(status: ThreadStatus, models?: ModelsView) {
  const mock = createMockApi({
    signedIn: true,
    threads: [thread(status)],
    ...(models === undefined ? {} : { models }),
  });
  server = setupServer(...mock.handlers);
  server.listen({ onUnhandledFrame: "error" });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <Harness />
      <Toaster />
    </QueryClientProvider>,
  );
  const chip = await screen.findByRole("button", { name: /^Model: .*\. Change model$/ });
  return { mock, chip };
}

describe("ModelChip", () => {
  it("says pi is not logged in when the server lists no models, and refetches on Retry", async () => {
    const { mock, chip } = await renderChip(
      { kind: "idle" },
      { harness: "pi", models: [], defaultModel: null },
    );
    await userEvent.click(chip);
    const menu = await screen.findByRole("menu");
    await waitFor(() =>
      expect(menu).toHaveTextContent(
        "pi is not logged in to any model provider. Run pi auth login <provider> on the machine running pi-canopy.",
      ),
    );
    mock.state.models = MOCK_MODELS;
    await userEvent.click(screen.getByRole("menuitem", { name: /Retry/ }));
    expect(
      await screen.findByRole("menuitemradio", { name: "Claude Opus 5.5" }),
    ).toBeInTheDocument();
    expect(menu).not.toHaveTextContent("pi is not logged in");
  });

  it("shows the thread's model and says a pick applies to next messages", async () => {
    const { chip } = await renderChip({ kind: "idle" });
    expect(chip).toHaveAttribute(
      "title",
      expect.stringContaining("Earlier replies keep their model"),
    );
    await userEvent.click(chip);
    const menu = await screen.findByRole("menu");
    expect(menu).toHaveTextContent("Applies to this thread's next messages.");
    expect(screen.getByRole("menuitemradio", { name: "Claude Opus 5.5" })).toBeChecked();
    expect(screen.getByRole("menuitemradio", { name: "Model default" })).toBeChecked();
  });

  it("patches the model, then shows the new one", async () => {
    const { mock, chip } = await renderChip({ kind: "idle" });
    await userEvent.click(chip);
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "Gemini 3 Pro" }));
    await waitFor(() => expect(mock.state.patches).toHaveLength(1));
    expect(mock.state.patches[0]).toMatchObject({
      threadId: ID,
      settings: { model: { provider: "google", id: "gemini-3-pro" } },
    });
    expect(
      await screen.findByRole("button", { name: "Model: gemini-3-pro. Change model" }),
    ).toBeInTheDocument();
  });

  it("still patches while a turn runs, and says the pick applies from the next message", async () => {
    const { mock, chip } = await renderChip({ kind: "discussing" });
    await userEvent.click(chip);
    expect(await screen.findByRole("menu")).toHaveTextContent("Applies from your next message.");
    await userEvent.click(screen.getByRole("menuitemradio", { name: "Gemini 3 Pro" }));
    await waitFor(() => expect(mock.state.patches).toHaveLength(1));
    expect(mock.state.patches[0]?.settings?.model).toEqual({
      provider: "google",
      id: "gemini-3-pro",
    });
    expect(
      await screen.findByText("gemini-3-pro applies from your next message"),
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("button", { name: "Model: gemini-3-pro. Change model" }),
    ).toBeInTheDocument();
  });

  it("patches the thinking level; Model default clears it", async () => {
    const { mock, chip } = await renderChip({ kind: "idle" });
    await userEvent.click(chip);
    await userEvent.click(await screen.findByRole("menuitemradio", { name: "High" }));
    await waitFor(() => expect(mock.state.patches).toHaveLength(1));
    expect(mock.state.patches[0]?.settings).toEqual({ thinkingLevel: "high" });
  });
});
