import type { BuildCard } from "@pi-canopy/shared/cards/cards";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";
import { renderApp } from "@/app/render-app";
import { threadView, userEntry } from "@/mocks/thread-fixtures";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const THREAD = "pt_00000000-0000-0000-0000-000000000002";

function openWith(card: Partial<BuildCard>) {
  const build: BuildCard = {
    kind: "build",
    key: "card:7",
    id: "7",
    reason: "It touches the sync code.",
    options: ["own_worktree", "project_folder"],
    recommended: "own_worktree",
    folderUsedBy: null,
    createdAt: 1,
    ...card,
  };
  const app = renderApp({
    path: `/r/root-1/t/${THREAD}`,
    api: {
      signedIn: true,
      threadViews: { [THREAD]: threadView({ entries: [userEntry(1, "do it")], cards: [build] }) },
    },
  });
  server = app.server;
  return app;
}

describe("the Ready to build card", () => {
  it("starts on the recommended choice, keeps the composer and sends what was picked", async () => {
    const app = openWith({});
    const user = userEvent.setup();
    const card = await screen.findByRole("region", { name: "Ready to build" });
    expect(within(card).getByRole("radio", { name: /Own worktree/ })).toBeChecked();
    expect(screen.getByRole("textbox", { name: "Message text" })).toBeVisible();

    await user.click(within(card).getByRole("radio", { name: /Project folder/ }));
    await user.click(within(card).getByRole("button", { name: "Start building" }));
    await waitFor(() =>
      expect(app.mock.state.cardAnswers).toEqual([
        { cardId: "7", answer: { kind: "build", choice: "project_folder" } },
      ]),
    );
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Ready to build" })).toBeNull(),
    );
  });

  it("picks nothing for the user when canopy advises against the agent's choice", async () => {
    const app = openWith({ recommended: null, folderUsedBy: "Sync rewrite" });
    const user = userEvent.setup();
    const card = await screen.findByRole("region", { name: "Ready to build" });
    expect(within(card).getByText(/“Sync rewrite” already changes files/)).toBeVisible();
    expect(within(card).getByRole("button", { name: "Start building" })).toBeDisabled();

    await user.click(within(card).getByRole("button", { name: "Not now" }));
    await waitFor(() =>
      expect(app.mock.state.cardAnswers).toEqual([{ cardId: "7", answer: { kind: "reject" } }]),
    );
  });
});
