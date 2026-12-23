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

  it("names the branch the worktree starts from when it is not the base branch", async () => {
    const app = openWith({});
    app.mock.state.checkout = { ...app.mock.state.checkout, branch: "feat/picker" };
    const card = await screen.findByRole("region", { name: "Ready to build" });
    expect(await within(card).findByText(/starts from feat\/picker/)).toBeVisible();
  });

  it("asks about uncommitted files, and lists them again when they changed", async () => {
    const app = openWith({});
    const user = userEvent.setup();
    const file = { path: "src/a.ts", change: "modified", added: 4, removed: 1 } as const;
    const dirty = { ...app.mock.state.checkout, files: [file], total: 1, version: "v2" };
    app.mock.state.checkout = dirty;
    const card = await screen.findByRole("region", { name: "Ready to build" });
    await user.click(within(card).getByRole("button", { name: "Start building" }));

    const step = await screen.findByRole("region", { name: "You have 1 uncommitted file" });
    expect(within(step).getByText("src/a.ts")).toBeVisible();
    expect(app.mock.state.cardAnswers).toEqual([]);
    app.mock.state.checkout = {
      ...dirty,
      files: [file, { ...file, path: "src/b.ts" }],
      total: 2,
      version: "v3",
    };
    const message = within(step).getByRole("textbox", { name: "Commit message" });
    await user.clear(message);
    await user.type(message, "wip: picker");
    await user.click(within(step).getByRole("button", { name: "Commit and start building" }));

    expect(await screen.findByText("src/b.ts")).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("changed");
    await user.click(screen.getByRole("button", { name: "Commit and start building" }));
    await waitFor(() =>
      expect(app.mock.state.cardAnswers).toEqual([
        {
          cardId: "7",
          answer: {
            kind: "build",
            choice: "own_worktree",
            uncommitted: { kind: "commit", message: "wip: picker", seen: "v3" },
          },
        },
      ]),
    );
  });

  it("only starts without the files when canopy cannot commit them", async () => {
    const app = openWith({});
    const user = userEvent.setup();
    app.mock.state.checkout = {
      ...app.mock.state.checkout,
      files: [{ path: "logo.png", change: "added", added: null, removed: 0 }],
      total: 1,
      commitProblem: "A merge is in progress.",
    };
    await user.click(await screen.findByRole("button", { name: "Start building" }));
    expect(await screen.findByRole("radio", { name: /Commit them first/ })).toBeDisabled();
    expect(screen.getByText("A merge is in progress.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Start building" }));
    await waitFor(() =>
      expect(app.mock.state.cardAnswers[0]?.answer).toEqual({
        kind: "build",
        choice: "own_worktree",
        uncommitted: { kind: "leave" },
      }),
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
