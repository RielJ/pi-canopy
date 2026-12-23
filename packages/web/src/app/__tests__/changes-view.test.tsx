import { Toaster } from "@/components/ui/sonner";
import type { ChatListItem } from "@/mocks/chat-list-item";
import { MOCK_FEATURE_ROOT_IDS, seedFeatureRoots } from "@/mocks/feature-roots-mock";
import { sampleData } from "@/mocks/fixtures";
import { threadView, userEntry } from "@/mocks/thread-fixtures";
import { defaultRunSettingsView } from "@pi-canopy/shared/settings/run-settings";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inProject, renderApp } from "../render-app";

let server: SetupServer | undefined;
let isWide = true;

beforeEach(() => {
  isWide = true;
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: isWide && query.startsWith("(min-width"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // Radix Select uses pointer capture and scrolls its options, which jsdom lacks.
  Element.prototype.hasPointerCapture = () => false;
  Element.prototype.releasePointerCapture = () => {};
  Element.prototype.setPointerCapture = () => {};
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  server?.close();
  server = undefined;
  vi.unstubAllGlobals();
});

const HEAD: ChatListItem = {
  id: "head-1",
  rootId: "head-1",
  parentId: null,
  kind: "head",
  title: "Trips",
  mode: "discuss",
  lifecycle: "active",
  archived: false,
  messageCount: 1,
  status: { kind: "idle" },
  dependsOn: [],
  pulledFrom: [],
  settings: defaultRunSettingsView(),
  lastActivityAt: 1_700_000_000_000,
};
const EDITOR: ChatListItem = {
  ...HEAD,
  id: "node-editor",
  parentId: HEAD.id,
  kind: "fork",
  title: "Trip editor",
  mode: "build",
};
const STOPS: ChatListItem = { ...EDITOR, id: "node-stops", title: "Stops" };

function openThread(thread: ChatListItem, search = "") {
  const app = renderApp({
    path: `/r/${HEAD.id}/t/${thread.id}${search}`,
    api: {
      signedIn: true,
      threads: [HEAD, EDITOR, STOPS],
      threadViews: { [thread.id]: threadView({ entries: [userEntry(1, "Hi")] }) },
    },
  });
  server = app.server;
  return app;
}

async function openChanges() {
  await userEvent.click(await screen.findByRole("button", { name: "Changes" }));
  return within(await screen.findByRole("dialog", { name: /^Changes:/ }));
}

const files = (scope: ReturnType<typeof within>) =>
  within(scope.getByRole("navigation", { name: "Changed files" }))
    .queryAllByRole("button")
    .map((button) => button.title.split("/").at(-1));

describe("the Changes view of a node", () => {
  it("shows every turn's changes, narrows to one, and closes back to the chat", async () => {
    const { router } = openThread(EDITOR);
    const view = await openChanges();
    await waitFor(() =>
      expect(files(view)).toEqual(["old-trips.md", "trip.png", "stops.ts", "trip-editor.tsx"]),
    );
    expect(view.getByRole("note")).toHaveTextContent("Turn 2 was recorded late");
    // A node has nothing to pick between.
    expect(view.queryByRole("button", { name: /^Node:/ })).toBeNull();

    await userEvent.click(view.getByRole("button", { name: /trip\.png/ }));
    expect(view.getByText(/^No lines to show\./)).toBeVisible();

    await userEvent.click(view.getByRole("combobox", { name: "Turn or commit" }));
    await userEvent.click(await screen.findByRole("option", { name: "Turn 1" }));
    await waitFor(() => expect(files(view)).toEqual(["stops.ts", "trip-editor.tsx"]));
    expect(view.queryByRole("note")).toBeNull();
    expect(router.state.location.search).toMatchObject({ changes: "all", turn: 1 });

    await userEvent.click(view.getByRole("button", { name: "Close changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByRole("form", { name: "Message" })).toBeVisible();
    expect(router.state.location.search).not.toHaveProperty("turn");
  });

  it("opens from a link, narrowed to a commit", async () => {
    openThread(EDITOR, "?changes=all&commit=a41f2c9");
    const view = within(await screen.findByRole("dialog", { name: /^Changes:/ }));
    await waitFor(() => expect(files(view)).toEqual(["stops.ts", "trip-editor.tsx"]));
    expect(view.getByRole("combobox", { name: "Turn or commit" })).toHaveTextContent(
      "Commit a41f2c9",
    );
  });

  it("shows one file at a time on a phone, with steps to the next", async () => {
    isWide = false;
    openThread(EDITOR);
    const view = await openChanges();
    expect(await view.findByText("1 of 4")).toBeVisible();
    expect(view.getByRole("button", { name: "Previous file" })).toBeDisabled();
    // The steps follow the list as shown: by folder, not in the order the server sent.
    expect(view.getByRole("button", { name: /^Files: ?old-trips\.md$/ })).toBeVisible();
    await userEvent.click(view.getByRole("button", { name: "Next file" }));
    expect(view.getByText("2 of 4")).toBeVisible();
  });

  it("closes the phone's file sheet on a pick, and keeps it closed on the way back", async () => {
    isWide = false;
    openThread(EDITOR);
    const view = await openChanges();
    await userEvent.click(await view.findByRole("button", { name: /^Files: ?old-trips\.md$/ }));
    const sheet = await screen.findByRole("dialog", { name: "Changed files" });
    await userEvent.click(within(sheet).getByRole("button", { name: /trip\.png/ }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Changed files" })).toBeNull());
    await userEvent.click(view.getByRole("button", { name: "Previous file" }));
    expect(view.getByText("1 of 4")).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "Changed files" })).toBeNull();
  });
});

describe("the Changes view of a HEAD", () => {
  it("groups files by node, and picks one node by the picker or the bracket keys", async () => {
    const { router } = openThread(HEAD);
    const view = await openChanges();
    const group = await view.findByRole("region", { name: "Trip editor" });
    expect(within(group).getAllByRole("button")).toHaveLength(4);
    expect(view.getByRole("region", { name: "Stops" })).toBeVisible();

    await userEvent.click(view.getByRole("button", { name: /^Node: ?All nodes$/ }));
    await userEvent.type(await screen.findByRole("combobox", { name: "Filter nodes" }), "sto");
    await userEvent.keyboard("{Enter}");
    expect(await view.findByRole("button", { name: /^Node: ?Stops$/ })).toBeVisible();
    await waitFor(() => expect(files(view)).toHaveLength(4));
    expect(router.state.location.search).toMatchObject({ changes: STOPS.id });

    await userEvent.keyboard("]");
    expect(await view.findByRole("button", { name: /^Node: ?All nodes$/ })).toBeVisible();
    await userEvent.keyboard("]");
    expect(await view.findByRole("button", { name: /^Node: ?Trip editor$/ })).toBeVisible();
  });
});

describe("comments on the diff", () => {
  const FIRST_LINE = "Comment on line 1";
  const pickStops = async (view: ReturnType<typeof within>) =>
    userEvent.click(await view.findByRole("button", { name: /stops\.ts/ }));

  it("keeps a comment under its line through a reload, then sends it", async () => {
    openThread(EDITOR);
    render(<Toaster />);
    let view = await openChanges();
    await pickStops(view);
    await userEvent.click(await view.findByRole("button", { name: FIRST_LINE }));
    await userEvent.type(view.getByRole("textbox", { name: "Comment" }), "Name the type.");
    // Shift stretches the open comment and keeps its text.
    const user = userEvent.setup();
    await user.keyboard("{Shift>}");
    await user.click(view.getByRole("button", { name: "Comment on line 3" }));
    await user.keyboard("{/Shift}");
    expect(view.getByText("stops.ts:1-3")).toBeVisible();
    expect(view.getByRole("textbox", { name: "Comment" })).toHaveValue("Name the type.");
    await userEvent.click(view.getByRole("button", { name: "Add comment" }));
    expect(view.getByRole("region", { name: "Comment on stops.ts:1-3" })).toHaveTextContent(
      "Name the type.",
    );
    expect(view.getByText("1 comment on 1 file")).toBeVisible();

    await userEvent.click(view.getByRole("button", { name: "Close changes" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    view = await openChanges();
    await userEvent.click(await view.findByRole("tab", { name: /^Comments/ }));
    const saved = await view.findByRole("region", { name: "Comment on stops.ts:1-3" });
    await userEvent.click(within(saved).getByRole("button", { name: "Edit" }));
    await userEvent.type(within(saved).getByRole("textbox"), " Please.{Meta>}{Enter}{/Meta}");
    expect(saved).toHaveTextContent("Name the type. Please.");

    await userEvent.click(view.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("Sent 1 comment on 1 file")).toBeInTheDocument();
    view = await openChanges();
    expect(view.queryByRole("button", { name: "Send" })).toBeNull();
  });

  it("closes the comment on Esc, not the view, and asks before it discards all", async () => {
    openThread(EDITOR);
    const view = await openChanges();
    await pickStops(view);
    await userEvent.click(await view.findByRole("button", { name: FIRST_LINE }));
    await userEvent.keyboard("{Escape}");
    expect(view.queryByRole("textbox", { name: "Comment" })).toBeNull();
    // From the keyboard: the arrows reach the next line, Enter opens it.
    view.getByRole("button", { name: FIRST_LINE }).focus();
    await userEvent.keyboard("{ArrowDown}{Enter}");
    await userEvent.type(view.getByRole("textbox", { name: "Comment" }), "No.");
    await userEvent.click(view.getByRole("button", { name: "Add comment" }));
    expect(view.getByRole("region", { name: "Comment on stops.ts:2" })).toBeVisible();
    await userEvent.click(view.getByRole("button", { name: "Discard" }));
    await userEvent.click(view.getByRole("button", { name: "Discard" }));
    await waitFor(() => expect(view.queryByRole("region", { name: /^Comment on/ })).toBeNull());
  });

  it("lets the user pick which node of a HEAD gets the comment", async () => {
    openThread(HEAD);
    const view = await openChanges();
    const group = await view.findByRole("region", { name: "Trip editor" });
    await userEvent.click(within(group).getByRole("button", { name: /stops\.ts/ }));
    await userEvent.click(await view.findByRole("button", { name: FIRST_LINE }));
    await userEvent.type(view.getByRole("textbox", { name: "Comment" }), "Yours.");
    await userEvent.click(view.getByRole("combobox", { name: "Send this comment to" }));
    await userEvent.click(await screen.findByRole("option", { name: "Stops" }));
    await userEvent.click(view.getByRole("button", { name: "Add comment" }));
    await userEvent.click(view.getByRole("tab", { name: /^Comments/ }));
    expect(await view.findByRole("region", { name: "Comments for Stops" })).toHaveTextContent(
      "Yours.",
    );
  });
});

describe("the review gate of a feature root", () => {
  function openFeature(progress?: { done: number; total: number; needsYou: number }) {
    const data = sampleData(Date.now());
    seedFeatureRoots(data, Date.now());
    const id = MOCK_FEATURE_ROOT_IDS.ready;
    const roots = data.roots.map((root) =>
      root.id === id && root.feature !== undefined && progress !== undefined
        ? { ...root, feature: { ...root.feature, progress } }
        : root,
    );
    ({ server } = renderApp({
      path: inProject(`/r/${id}/t/${id}`),
      api: { signedIn: true, ...data, roots },
    }));
  }

  it("approves, then grafts without asking, and shows why a graft was refused", async () => {
    openFeature();
    render(<Toaster />);
    const view = await openChanges();
    await userEvent.click(await view.findByRole("button", { name: "Approve" }));
    expect(await view.findByText("Approved")).toBeVisible();
    expect(view.queryByRole("button", { name: "Approve" })).toBeNull();

    await userEvent.click(view.getByRole("button", { name: "Graft into main" }));
    expect(await view.findByRole("alert")).toHaveTextContent("uncommitted changes");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await userEvent.click(view.getByRole("button", { name: "Graft into main" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("Grafted into main")).toBeInTheDocument();
  });

  it("offers no Approve while a node is not done", async () => {
    openFeature({ done: 1, total: 2, needsYou: 0 });
    const view = await openChanges();
    expect(await view.findByText(/^1 of 2/)).toBeVisible();
    expect(view.queryByRole("button", { name: "Approve" })).toBeNull();
    expect(view.queryByRole("button", { name: /^Graft/ })).toBeNull();
  });
});
