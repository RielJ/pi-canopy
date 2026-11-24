/**
 * W10.2 Lineage & dependencies, read-only parts: ⋯ → Lineage & graph and the fork chip open the
 * panel; it shows the path, the fork siblings, what the thread waits on, and a way into the graph.
 */
import { forkBranch, forkGroup } from "@/mocks/fork-fixtures";
import { graphEdge, graphNode, graphPatch } from "@/mocks/graph-mock";
import { threadView, userEntry } from "@/mocks/thread-fixtures";
import {
  defaultRunSettingsView,
  type ChatListItem,
  type GraphEdge,
  type GraphNode,
  type ServerMessage,
  type ThreadForksMessage,
} from "@pi-canopy/shared";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderApp } from "./render-app";

let server: SetupServer | undefined;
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
  item("match", { parentId: "syntax", title: "Map pattern matching in match" }),
  item("literal", { parentId: "syntax", title: "Map and Set literal form" }),
  item("perf", { parentId: "syntax", title: "Lookup performance" }),
  item("docs", { title: "Docs pass" }),
];

const FORK_OF: Record<string, string> = { match: "g1", literal: "g1", perf: "g1", syntax: "g0" };
const STATUS: Record<string, GraphNode["status"]> = {
  literal: { kind: "done" },
  perf: { kind: "discussing" },
};

const nodes: GraphNode[] = threads.map((thread) =>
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

const edges: GraphEdge[] = [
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
      `/r/${ROOT}/t/${ROOT}`,
    );
    expect(
      path.getByRole("link", { name: "Syntax: literals and pattern matching" }),
    ).toHaveAttribute("href", `/r/${ROOT}/t/syntax`);
    expect(path.getByText("Map pattern matching in match")).toHaveAttribute("aria-current", "page");

    const siblings = section(panel, "Siblings · 1/2 done");
    expect(siblings.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Map and Set literal form, Done",
      "Lookup performance, Discussing",
    ]);

    const waitsOn = section(panel, "Waits on");
    expect(waitsOn.getByRole("link", { name: "Docs pass" })).toHaveAttribute(
      "href",
      `/r/${ROOT}/t/docs`,
    );

    expect(panel.getByRole("link", { name: "Open in graph" })).toHaveAttribute(
      "href",
      `/r/${ROOT}?focus=match`,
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
    await waitFor(() => expect(app.router.state.location.pathname).toBe(`/r/${ROOT}/t/literal`));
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
          anchorEntryId: "1",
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
    expect(section(panel, "Siblings · 1/2 done").getAllByRole("link")).toHaveLength(2);
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(trigger).toHaveFocus());
  });
});
