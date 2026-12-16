import { renderApp } from "@/app/render-app";
import { threadView, userEntry } from "@/mocks/thread-fixtures";
import type { Card } from "@pi-canopy/shared/engine/cards";
import { TERMINAL_CARDS_DOC } from "@pi-canopy/shared/terminal/terminal-api";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const THREAD = "pt_00000000-0000-0000-0000-000000000002";
const owner = { type: "node", treeId: "root-1", nodeId: THREAD } as const;
const confirm: Card = {
  id: 5,
  owner,
  source: "extension",
  prompt: { kind: "confirm", title: "Push the branch?", message: "" },
  status: { state: "open" },
  createdAt: 1,
};

function openThread(cards: readonly Card[]) {
  const docs = cards.length === 0 ? {} : { [TERMINAL_CARDS_DOC]: { cards } };
  const app = renderApp({
    path: `/r/root-1/t/${THREAD}`,
    api: {
      signedIn: true,
      // The mock answers cards from this list, whoever owns them.
      terminalCards: [...cards],
      threadViews: { [THREAD]: threadView({ entries: [userEntry(1, "ship it")], docs }) },
    },
  });
  server = app.server;
  return app;
}

describe("a pi node's dialog cards", () => {
  it("replace the composer and send the answer", async () => {
    const app = openThread([confirm]);
    const user = userEvent.setup();
    const stepper = await screen.findByRole("region", { name: "Agent is waiting" });
    expect(within(stepper).getByText("Push the branch?")).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Message text" })).toBeNull();

    await user.click(within(stepper).getByRole("button", { name: "Yes" }));
    await waitFor(() =>
      expect(app.mock.state.cardAnswers).toEqual([
        { cardId: 5, answer: { kind: "confirm", value: true } },
      ]),
    );
  });

  it("leave the composer alone when the node waits on nothing", async () => {
    openThread([]);
    await screen.findByRole("textbox", { name: "Message text" });
    expect(screen.queryByRole("region", { name: "Agent is waiting" })).toBeNull();
  });
});
