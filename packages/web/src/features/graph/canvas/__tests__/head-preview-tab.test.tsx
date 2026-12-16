import { mockContractRoute } from "@/mocks/mock-route";
import type { PreviewCommand, PreviewView } from "@pi-canopy/shared/contract/previews/preview";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { HeadPreviewTab, previewLinkText, shownPreview } from "../head-preview-tab";

function preview(overrides: Partial<PreviewView> = {}): PreviewView {
  return {
    id: "p-1",
    threadId: "head-1",
    name: "dev",
    command: "pnpm dev --port 7431",
    state: "ready",
    source: { kind: "commit", commit: "abcdef1", behind: 0 },
    url: "https://mac.tail1.ts.net:7431/",
    localUrl: "http://127.0.0.1:7431/",
    startedAt: 1_700_000_000_000,
    exit: null,
    error: null,
    ...overrides,
  };
}

const state: { entries: PreviewCommand[]; previews: PreviewView[]; available: boolean } = {
  entries: [],
  previews: [],
  available: true,
};
const started: string[] = [];

const server = setupServer(
  mockContractRoute("threadPreviews", () => state),
  mockContractRoute("startPreview", ({ body }) => {
    started.push(body.name);
    const next = preview({ name: body.name });
    state.previews = [next];
    return next;
  }),
  mockContractRoute("stopPreview", () => {
    const next = preview({ state: "stopped", exit: { code: null, signal: "SIGTERM" } });
    state.previews = [next];
    return next;
  }),
);

beforeAll(() => server.listen({ onUnhandledFrame: "error" }));
afterEach(() => {
  state.entries = [];
  state.previews = [];
  state.available = true;
  started.length = 0;
});
afterAll(() => server.close());

function renderTab() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <HeadPreviewTab threadId="head-1" emphasis="normal" />
    </QueryClientProvider>,
  );
}

const DEV = { name: "dev", command: "pnpm dev --port {port}" };

describe("HeadPreviewTab", () => {
  it("runs the only command, then links the preview and stops it", async () => {
    state.entries = [DEV];
    renderTab();
    const run = await screen.findByRole("button", { name: "Run preview" });
    // React Flow's node wrapper sets pointer-events: none; the tab must turn them back on.
    expect(screen.getByTestId("head-preview-tab")).toHaveClass("pointer-events-auto");
    await userEvent.click(run);
    expect(started).toEqual(["dev"]);

    const link = await screen.findByRole("link", { name: "Open preview dev" });
    expect(link).toHaveAttribute("href", "https://mac.tail1.ts.net:7431/");
    expect(link).toHaveTextContent("mac:7431");
    expect(screen.getByRole("button", { name: "Copy preview link" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Stop preview dev" }));
    expect(await screen.findByRole("button", { name: "Run preview" })).toBeInTheDocument();
  });

  it("names each command in a menu when the project has several", async () => {
    state.entries = [DEV, { name: "docs", command: "pnpm docs --port {port}" }];
    renderTab();
    await userEvent.click(await screen.findByRole("button", { name: "Run preview" }));
    await userEvent.click(await screen.findByRole("menuitem", { name: /docs/ }));
    expect(started).toEqual(["docs"]);
  });

  it("says Starting with Stop while the preview comes up", async () => {
    state.entries = [DEV];
    state.previews = [preview({ state: "starting" })];
    renderTab();
    expect(await screen.findByText("Starting")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Stop preview dev" })).toBeInTheDocument();
  });

  it("shows the exit code and retries a failed preview", async () => {
    state.entries = [DEV];
    state.previews = [preview({ state: "failed", exit: { code: 1, signal: null }, error: "boom" })];
    renderTab();
    expect(await screen.findByText("Exited 1")).toHaveAttribute("title", "boom");
    await userEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(started).toEqual(["dev"]);
  });

  it("renders nothing without preview commands or without a repo", async () => {
    const { container, unmount } = renderTab();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(container).toBeEmptyDOMElement();
    unmount();

    state.entries = [DEV];
    state.available = false;
    const second = renderTab();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(second.container).toBeEmptyDOMElement();
  });
});

describe("shownPreview", () => {
  it("shows the newest preview unless it stopped", () => {
    expect(shownPreview([])).toBeUndefined();
    expect(shownPreview([preview({ state: "stopped" })])).toBeUndefined();
    expect(shownPreview([preview({ id: "new" }), preview({ id: "old" })])?.id).toBe("new");
  });
});

describe("previewLinkText", () => {
  it("shortens a tailnet URL and names a local-only preview", () => {
    expect(previewLinkText(preview())).toBe("mac:7431");
    expect(previewLinkText(preview({ url: null }))).toBe("this Mac :7431");
  });
});
