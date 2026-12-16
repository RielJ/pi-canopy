/**
 * W10.2 Lineage & dependencies: ⋯ → Lineage & graph and the fork chip open the panel; it shows
 * the path, the fork siblings, what the thread waits on, and a way into the graph. Pull prompts
 * pull a finished thread's summary or dismiss it; Waits on removes and links dependencies.
 */
import { forkBranch, forkGroup } from "@/mocks/fork-fixtures";
import { graphEdge, graphNode, graphPatch } from "@/mocks/graph-mock";
import { threadView, userEntry } from "@/mocks/thread-fixtures";
import type { ChatListItem } from "@/mocks/chat-list-item";
import type { TreeEdge, TreeNode } from "@pi-canopy/shared/contract/tree/tree";
import type { ThreadForksMessage } from "@pi-canopy/shared/contract/sync/sync";
import type { ServerMessage } from "@pi-canopy/shared/contract/sync/sync";
import { defaultRunSettingsView } from "@pi-canopy/shared/contract/settings/run-settings";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inProject, renderApp } from "../render-app";

let server: SetupServer | undefined;
beforeEach(() => {
  // The link search (cmdk) measures its list; jsdom has no ResizeObserver.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  server?.close();
  server = undefined;
  vi.unstubAllGlobals();
});

const ROOT = "root-1";

function item(id: string, overrides: Partial<ChatListItem> = {}): ChatListItem {
  return {
    id,
    rootId: ROOT,
    parentId: ROOT,
    kind: "fork",
    title: `Thread ${id}`,
    mode: "discuss",
    lifecycle: "active",
    archived: false,
    messageCount: 1,
    status: { kind: "idle" },
    dependsOn: [],
    pulledFrom: [],
    settings: defaultRunSettingsView(),
    lastActivityAt: 1_700_000_000_000,
    ...overrides,
  };
}

const threads: ChatListItem[] = [
  item(ROOT, { kind: "head", parentId: null, title: "Maps and sets in Std" }),
  item("syntax", { title: "Syntax: literals and pattern matching" }),
  item("match", {
    parentId: "syntax",
    title: "Map pattern matching in match",
    dependsOn: ["docs"],
  }),
  item("literal", {
    parentId: "syntax",
    title: "Map and Set literal form",
    status: { kind: "done" },
  }),
  item("perf", { parentId: "syntax", title: "Lookup performance" }),
  item("docs", { title: "Docs pass" }),
];

const FORK_OF: Record<string, string> = { match: "g1", literal: "g1", perf: "g1", syntax: "g0" };
const STATUS: Record<string, TreeNode["status"]> = {
  literal: { kind: "done" },
  perf: { kind: "discussing" },
};

const nodes: TreeNode[] = threads.map((thread) =>
  graphNode(thread.id, {
    rootId: ROOT,
    parentId: thread.parentId,
    forkGroupId: FORK_OF[thread.id] ?? null,
    kind: thread.kind,
    label: thread.kind === "head" ? "HEAD" : "THREAD",
    title: thread.title,
    status: STATUS[thread.id] ?? { kind: "idle" },
  }),
);

const edges: TreeEdge[] = [
  ...threads.flatMap((thread) =>
    thread.parentId === null ? [] : [graphEdge("parent", thread.parentId, thread.id)],
  ),
  graphEdge("dependency", "docs", "match"),
];

async function open(threadId: string) {
  const app = renderApp({
    path: `/r/${ROOT}/t/${threadId}`,
    api: {
      signedIn: true,
      threads,
      threadViews: Object.fromEntries(
        threads.map((thread) => [thread.id, threadView({ entries: [userEntry(1, "Hi")] })]),
      ),
    },
  });
  server = app.server;
  await screen.findByRole("form", { name: "Message" });
  const isGraphSubscribe = (message: unknown) =>
    typeof message === "object" &&
    message !== null &&
    "type" in message &&
    message.type === "subscribe" &&
    "subscription" in message &&
    JSON.stringify(message.subscription) === JSON.stringify({ topic: "graph", rootId: ROOT });
  await waitFor(() =>
    expect(app.mock.state.sockets.some((socket) => socket.received.some(isGraphSubscribe))).toBe(
      true,
    ),
  );
  const message: ServerMessage = graphPatch({
    rootId: ROOT,
    reset: true,
    upsertNodes: nodes,
    upsertEdges: edges,
  });
  act(() => app.mock.state.sockets.forEach((socket) => socket.send(message)));
  // A HEAD shows no crumbs; a branch's crumbs mean the graph landed.
  if (threadId !== ROOT) await screen.findByRole("navigation", { name: "Thread path" });
  return app;
}

async function openFromMenu() {
  const trigger = screen.getByRole("button", { name: "Thread actions" });
  await userEvent.click(trigger);
  await userEvent.click(await screen.findByRole("menuitem", { name: "Lineage & graph" }));
  const panel = await screen.findByRole("dialog", { name: "Lineage & dependencies" });
  return { trigger, panel: within(panel) };
}

function section(panel: ReturnType<typeof within>, name: RegExp | string) {
  return within(panel.getByRole("region", { name }));
}

describe("lineage panel", () => {
  it("opens from ⋯ → Lineage & graph with the path, siblings, waits-on and graph link", async () => {
    await open("match");
    const { panel } = await openFromMenu();

    const path = section(panel, "Path");
    expect(path.getByRole("link", { name: "Maps and sets in Std" })).toHaveAttribute(
      "href",
      inProject(`/r/${ROOT}/t/${ROOT}`),
    );
    expect(
      path.getByRole("link", { name: "Syntax: literals and pattern matching" }),
    ).toHaveAttribute("href", inProject(`/r/${ROOT}/t/syntax`));
    expect(path.getByText("Map pattern matching in match")).toHaveAttribute("aria-current", "page");

    const siblings = section(panel, "Siblings · 1/2 done");
    expect(siblings.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Map and Set literal form, Done",
      "Lookup performance, Discussing",
    ]);

    const waitsOn = section(panel, "Waits on");
    expect(waitsOn.getByRole("link", { name: "Docs pass" })).toHaveAttribute(
      "href",
      inProject(`/r/${ROOT}/t/docs`),
    );

    expect(panel.getByRole("link", { name: "Open in Canopy" })).toHaveAttribute(
      "href",
      inProject(`/r/${ROOT}?focus=match`),
    );
  });

  it("shows empty states on a HEAD: only itself in the path, no siblings, waits on nothing", async () => {
    await open(ROOT);
    const { panel } = await openFromMenu();
    expect(await section(panel, "Path").findByText("Maps and sets in Std")).toHaveAttribute(
      "aria-current",
      "page",
    );
    expect(section(panel, "Siblings").getByText(/No siblings/)).toBeInTheDocument();
    expect(section(panel, "Waits on").getByText("Waits on no other thread.")).toBeInTheDocument();
  });

  it("navigates to a sibling from its chip", async () => {
    const app = await open("match");
    const { panel } = await openFromMenu();
    await userEvent.click(
      section(panel, /^Siblings/).getByRole("link", { name: /Map and Set literal form/ }),
    );
    await waitFor(() =>
      expect(app.router.state.location.pathname).toBe(inProject(`/r/${ROOT}/t/literal`)),
    );
  });

  it("closes on Esc and returns focus to ⋯", async () => {
    await open("match");
    const { trigger } = await openFromMenu();
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Lineage & dependencies" })).toBeNull(),
    );
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("opens from the fork chip and returns focus to it on close", async () => {
    const app = await open("syntax");
    const message: ThreadForksMessage = {
      type: "thread.forks",
      id: "syntax",
      groups: [
        forkGroup({
          id: "g1",
          anchorKey: "u1",
          branches: [forkBranch("match"), forkBranch("literal", { status: { kind: "done" } })],
        }),
      ],
    };
    act(() => app.mock.state.sockets.forEach((socket) => socket.send(message)));
    const chip = await screen.findByRole("button", { name: "1 open branch: show lineage" });
    await userEvent.click(chip);
    const panel = within(await screen.findByRole("dialog", { name: "Lineage & dependencies" }));
    expect(
      section(panel, "Path").getByText("Syntax: literals and pattern matching"),
    ).toHaveAttribute("aria-current", "page");
    await userEvent.click(panel.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(chip).toHaveFocus());
  });

  it("shows the Graph section beside the chat on a wide screen, and hides it on demand", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query,
      matches: query === "(min-width: 1024px)" || query === "(min-width: 1280px)",
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    await open("match");
    const graph = within(await screen.findByRole("navigation", { name: "Canopy" }));
    await userEvent.click(graph.getByRole("tab", { name: "Lineage" }));
    expect(
      within(graph.getByRole("region", { name: "Siblings 1/3 done" })).getAllByRole("link"),
    ).toHaveLength(3);
    expect(graph.getByRole("region", { name: "Ancestors" })).toBeInTheDocument();
    await userEvent.click(graph.getByRole("button", { name: "Hide graph" }));
    expect(screen.queryByRole("navigation", { name: "Canopy" })).toBeNull();
    const show = screen.getByRole("button", { name: "Show graph" });
    await userEvent.click(show);
    expect(await screen.findByRole("navigation", { name: "Canopy" })).toBeInTheDocument();
  });

  it("lists sub-branches under a child collapsed, and the chevron opens and closes them", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query,
      matches: query === "(min-width: 1024px)" || query === "(min-width: 1280px)",
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    await open(ROOT);
    const graph = within(await screen.findByRole("navigation", { name: "Canopy" }));
    await userEvent.click(graph.getByRole("tab", { name: "Lineage" }));
    const children = within(graph.getByRole("region", { name: "Children 0/2 done" }));
    expect(children.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Syntax: literals and pattern matching, Idle",
      "Docs pass, Idle",
    ]);
    // Only a child with branches of its own gets a toggle; it starts collapsed.
    const toggle = children.getByRole("button", {
      name: "Branches under Syntax: literals and pattern matching",
    });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveTextContent("3");
    expect(children.getAllByRole("button")).toHaveLength(1);

    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const nested = within(
      children.getByRole("list", { name: "Branches under Syntax: literals and pattern matching" }),
    );
    expect(nested.getAllByRole("link").map((link) => link.getAttribute("href"))).toEqual([
      inProject(`/r/${ROOT}/t/match`),
      inProject(`/r/${ROOT}/t/literal`),
      inProject(`/r/${ROOT}/t/perf`),
    ]);

    await userEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(children.queryByRole("link", { name: /Lookup performance/ })).toBeNull();
  });

  it("hides the composer's lineage chip while the Graph section is on screen", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query,
      matches: query === "(min-width: 1024px)",
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const app = await open("syntax");
    const message: ThreadForksMessage = {
      type: "thread.forks",
      id: "syntax",
      groups: [forkGroup({ id: "g1", anchorKey: "u1", branches: [forkBranch("match")] })],
    };
    act(() => app.mock.state.sockets.forEach((socket) => socket.send(message)));
    const graph = await screen.findByRole("navigation", { name: "Canopy" });
    expect(screen.queryByRole("button", { name: "1 open branch: show lineage" })).toBeNull();
    await userEvent.click(within(graph).getByRole("button", { name: "Hide graph" }));
    expect(
      await screen.findByRole("button", { name: "1 open branch: show lineage" }),
    ).toBeInTheDocument();
  });

  it("opens as a bottom sheet on a phone", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query,
      matches: query === "(max-width: 767px)",
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    await open("match");
    const { trigger, panel } = await openFromMenu();
    expect(screen.getByRole("dialog", { name: "Lineage & dependencies" })).toHaveAttribute(
      "data-side",
      "bottom",
    );
    // The sheet's openers ask for lineage, so it opens on Lineage; Overview is the other tab.
    expect(panel.getByRole("tab", { name: "Lineage" })).toHaveAttribute("aria-selected", "true");
    expect(panel.getByRole("tab", { name: "Overview" })).toBeInTheDocument();
    expect(section(panel, "Siblings · 1/2 done").getAllByRole("link")).toHaveLength(2);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it("pulls a finished sibling's summary from its prompt", async () => {
    const app = await open("match");
    const { panel } = await openFromMenu();
    const prompts = within(panel.getByRole("list", { name: "Pull prompts" }));
    expect(prompts.getByRole("listitem")).toHaveTextContent(
      "“Map and Set literal form” finished — pull its summary?",
    );
    await userEvent.click(prompts.getByRole("button", { name: "Pull Map and Set literal form" }));
    await waitFor(() =>
      expect(app.mock.state.pulls).toEqual([
        expect.objectContaining({ threadId: "match", fromThreadId: "literal" }),
      ]),
    );
    await waitFor(() => expect(panel.queryByRole("list", { name: "Pull prompts" })).toBeNull());
    expect(
      await screen.findByText("Pulled summary from Map and Set literal form", {
        selector: "[data-row-key] *",
      }),
    ).toBeInTheDocument();
  });

  it("dismisses a prompt for this thread, also after the panel reopens", async () => {
    const app = await open("match");
    const { panel } = await openFromMenu();
    await userEvent.click(panel.getByRole("button", { name: "Dismiss Map and Set literal form" }));
    expect(panel.queryByRole("list", { name: "Pull prompts" })).toBeNull();
    await userEvent.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "Lineage & dependencies" })).toBeNull(),
    );
    const reopened = await openFromMenu();
    expect(reopened.panel.queryByRole("list", { name: "Pull prompts" })).toBeNull();
    expect(app.mock.state.pulls).toEqual([]);
  });

  it("removes a dependency from Waits on", async () => {
    const app = await open("match");
    const { panel } = await openFromMenu();
    await userEvent.click(
      section(panel, "Waits on").getByRole("button", { name: "Remove Docs pass" }),
    );
    await waitFor(() =>
      expect(app.mock.state.patches).toEqual([
        expect.objectContaining({ threadId: "match", dependsOn: [] }),
      ]),
    );
    expect(await section(panel, "Waits on").findByText("Waits on no other thread.")).toBeVisible();
  });

  it("links a thread from the search, which leaves out the thread and its descendants", async () => {
    const app = await open("syntax");
    const { panel } = await openFromMenu();
    const waitsOn = section(panel, "Waits on");
    await userEvent.click(waitsOn.getByRole("button", { name: "Link a thread this waits on…" }));
    const options = waitsOn.getAllByRole("option").map((option) => option.textContent);
    expect(options).toEqual(["Maps and sets in StdIdle", "Docs passIdle"]);

    await userEvent.type(waitsOn.getByRole("combobox"), "docs");
    expect(waitsOn.getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Docs passIdle",
    ]);
    await userEvent.keyboard("{Enter}");
    await waitFor(() =>
      expect(app.mock.state.patches).toEqual([
        expect.objectContaining({ threadId: "syntax", dependsOn: ["docs"] }),
      ]),
    );
    expect(await waitsOn.findByRole("link", { name: "Docs pass" })).toHaveAttribute(
      "href",
      inProject(`/r/${ROOT}/t/docs`),
    );
    expect(waitsOn.queryByRole("combobox")).toBeNull();
  });

  it("shows the server's cycle error under the search", async () => {
    const app = await open("docs");
    const { panel } = await openFromMenu();
    const waitsOn = section(panel, "Waits on");
    await userEvent.click(waitsOn.getByRole("button", { name: "Link a thread this waits on…" }));
    await userEvent.click(waitsOn.getByRole("option", { name: /Map pattern matching in match/ }));
    expect(await waitsOn.findByRole("alert")).toHaveTextContent(
      "dependsOn would create a cycle: docs → match → docs",
    );
    expect(waitsOn.getByRole("combobox")).toBeVisible();
    expect(app.mock.state.patches).toEqual([]);
  });
});
