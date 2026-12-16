/**
 * The chat header's status chip is live (W5 tester finding): it kept "Waiting 0/1" after the
 * branch finished, because it read the thread list, which nothing refetches. It reads the graph
 * topic now, the same projection status the graph and the fork card show.
 */
import { forkBranch, forkGroup } from "@/mocks/fork-fixtures";
import { graphNode, graphPatch } from "@/mocks/graph-mock";
import { threadView, userEntry } from "@/mocks/thread-fixtures";
import type { ChatListItem } from "@/mocks/chat-list-item";
import type { ThreadForksMessage } from "@pi-canopy/shared/contract/sync/sync";
import type { ServerMessage } from "@pi-canopy/shared/contract/sync/sync";
import { defaultRunSettingsView } from "@pi-canopy/shared/contract/settings/run-settings";
import { act, screen, waitFor, within } from "@testing-library/react";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { renderApp } from "../render-app";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const ROOT = "root-1";

const parent: ChatListItem = {
  id: ROOT,
  rootId: ROOT,
  parentId: null,
  kind: "head",
  title: "Web shell",
  mode: "discuss",
  lifecycle: "active",
  archived: false,
  messageCount: 1,
  status: { kind: "waiting", settled: 0, total: 1 },
  dependsOn: [],
  pulledFrom: [],
  settings: defaultRunSettingsView(),
  lastActivityAt: 1_700_000_000_000,
};

/** The status chip in the chat's top bar. */
function header() {
  return within(screen.getByRole("heading", { level: 1 }).closest<HTMLElement>("[data-top-bar]")!);
}

describe("chat header status", () => {
  it("follows the graph topic: a settled branch updates the Waiting count without a reload", async () => {
    const app = renderApp({
      path: `/r/${ROOT}/t/${ROOT}`,
      api: {
        signedIn: true,
        threads: [parent],
        threadViews: { [ROOT]: threadView({ entries: [userEntry(1, "Which router?")] }) },
      },
    });
    server = app.server;
    await screen.findByRole("heading", { level: 1, name: "Web shell" });
    expect(await header().findByText("Waiting 0/1")).toBeVisible();
    await waitFor(() =>
      expect(
        app.mock.state.sockets.some((socket) =>
          socket.received.some(
            (message) =>
              typeof message === "object" &&
              message !== null &&
              "subscription" in message &&
              JSON.stringify(message.subscription) ===
                JSON.stringify({ topic: "graph", rootId: ROOT }),
          ),
        ),
      ).toBe(true),
    );

    // The server sends both when the branch settles: the fork card's list and the graph patch.
    const push = (message: ServerMessage | ThreadForksMessage) =>
      act(() => app.mock.state.sockets.forEach((socket) => socket.send(message)));
    push({
      type: "thread.forks",
      id: ROOT,
      groups: [
        forkGroup({
          id: "g1",
          anchorKey: "u1",
          state: "settled",
          branches: [forkBranch("b1", { title: "TanStack", status: { kind: "done" } })],
        }),
      ],
    });
    push(
      graphPatch({
        rootId: ROOT,
        upsertNodes: [
          graphNode(ROOT, { rootId: ROOT, status: { kind: "waiting", settled: 1, total: 1 } }),
        ],
      }),
    );

    expect(await header().findByText("Waiting 1/1")).toBeVisible();
    expect(header().queryByText("Waiting 0/1")).toBeNull();
  });
});
