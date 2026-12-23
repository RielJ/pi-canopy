import { threadView, userEntry } from "@/mocks/thread-fixtures";
import { TREE_CLOSE_IDS, treeCloseData } from "@/mocks/tree-close-fixtures";
import { render, screen, within } from "@testing-library/react";
import type { SetupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { Toaster } from "@/components/ui/sonner";
import { renderApp } from "../render-app";

// An old Durable tree archived read-only (option1-rewrite.md S45): the list marks its root, and
// every thread in it shows the archived banner where the composer was.

class StubResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}
beforeAll(() => {
  vi.stubGlobal("ResizeObserver", StubResizeObserver);
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
});
afterAll(() => vi.unstubAllGlobals());

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const IDS = TREE_CLOSE_IDS;
const PROJECT = "p-canopy";

function openApp(path: string) {
  const data = treeCloseData(Date.now(), { running: false });
  render(<Toaster />);
  const app = renderApp({
    path,
    api: {
      signedIn: true,
      ...data,
      archivedRootIds: [IDS.plain],
      threadViews: Object.fromEntries(
        data.threads.map((t) => [t.id, threadView({ entries: [userEntry(1, t.title)] })]),
      ),
    },
  });
  server = app.server;
  return app;
}

describe("an archived Durable tree", () => {
  it("marks only the archived root in the list", async () => {
    openApp(`/p/${PROJECT}/terminal/all`);
    const list = await screen.findByRole("list", { name: "All sessions" });
    const archived = await within(list).findAllByRole("link", { name: /Archived, read-only/ });
    expect(archived).toHaveLength(1);
    expect(within(list).getAllByText("Archived")).toHaveLength(1);
  });

  it("shows the read-only banner instead of the composer, with the ⋯ menu", async () => {
    openApp(`/p/${PROJECT}/r/${IDS.plain}/t/${IDS.plain}`);
    const banner = await screen.findByRole("status", { name: "Archived tree, read-only" });
    expect(within(banner).getByRole("button", { name: "Thread actions" })).toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "Message text" })).toBeNull();
  });

  it("keeps the composer on a tree that is not archived", async () => {
    openApp(`/p/${PROJECT}/r/${IDS.feature}/t/${IDS.feature}`);
    expect(await screen.findByRole("textbox", { name: "Message text" })).toBeInTheDocument();
    expect(screen.queryByRole("status", { name: "Archived tree, read-only" })).toBeNull();
  });
});
