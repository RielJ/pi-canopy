import type { BuildCard } from "@pi-canopy/shared/cards/cards";
import type { SplitProposal } from "@pi-canopy/shared/cards/split";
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

const SPLIT: SplitProposal = {
  agents: [
    {
      title: "Service worker",
      brief: "Cache the list.",
      mode: "build",
      profile: "implement",
      model: "anthropic/claude-opus-5-5",
      skills: ["tdd"],
      owns: ["src/sw.ts"],
    },
    { title: "IndexedDB", brief: "Keep a copy.", mode: "build" },
    { title: "Timing", brief: "Time both.", mode: "discuss", dependsOn: [0, 1] },
  ],
  profiles: ["explore", "implement"],
  movesSession: true,
};

describe("separate sessions on the card", () => {
  it("starts the ones the user kept, as they changed them", async () => {
    const app = openWith({
      options: ["separate", "own_worktree", "project_folder"],
      recommended: "separate",
      sessions: [
        { title: "Search", brief: "Build search." },
        { title: "Export", brief: "Build export.", task: "export-csv" },
        { title: "Import", brief: "Build import." },
      ],
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Review 3 sessions" }));
    const step = await screen.findByRole("region", { name: "Start 3 sessions" });
    await user.click(within(step).getByRole("button", { name: "Remove Import" }));

    await user.click(within(step).getByRole("button", { name: "Edit Search" }));
    const title = within(step).getByRole("textbox", { name: "Title" });
    await user.clear(title);
    await user.type(title, "Export");
    expect(within(step).getByRole("alert")).toHaveTextContent("Another session has this title");
    expect(within(step).getByRole("button", { name: "Done" })).toBeDisabled();
    await user.type(title, " preview");
    await user.click(within(step).getByRole("button", { name: "Done" }));

    await user.click(within(step).getByRole("button", { name: "Start 2 sessions" }));
    await waitFor(() =>
      expect(app.mock.state.cardAnswers[0]?.answer).toEqual({
        kind: "build",
        choice: "separate",
        sessions: [
          { title: "Export preview", brief: "Build search." },
          { title: "Export", brief: "Build export.", task: "export-csv" },
        ],
      }),
    );
  });
});

describe("the split on the card", () => {
  const offered = {
    options: ["split", "own_worktree", "project_folder"],
    recommended: "split",
    split: SPLIT,
  } as const;

  async function review(card: Partial<BuildCard> = {}) {
    const app = openWith({ ...offered, options: [...offered.options], ...card });
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Review 3 agents" }));
    return { app, user, step: await screen.findByRole("region", { name: "Split into 3 agents" }) };
  }

  it("lists what each agent does, and starts them as proposed", async () => {
    const { app, user, step } = await review();
    const rows = within(within(step).getByRole("list", { name: "Agents" })).getAllByRole(
      "listitem",
    );
    expect(rows[0]).toHaveTextContent(/Cache the list\..*Build.*implement.*src\/sw\.ts.*tdd/);
    expect(rows[2]).toHaveTextContent(/Discuss.*Waits forService worker, IndexedDB/);

    await user.click(within(step).getByRole("checkbox", { name: /Don’t ask again/ }));
    await user.click(within(step).getByRole("button", { name: "Start 3 agents" }));
    await waitFor(() =>
      expect(app.mock.state.cardAnswers).toEqual([
        {
          cardId: "7",
          answer: { kind: "build", choice: "split", agents: SPLIT.agents, dontAskAgain: true },
        },
      ]),
    );
  });

  it("edits an agent; another profile brings its own model and skills", async () => {
    const { app, user, step } = await review();
    await user.click(within(step).getByRole("button", { name: "Edit Service worker" }));
    const form = within(step).getByRole("form", { name: "Edit Service worker" });
    expect(within(step).getByRole("button", { name: "Start 3 agents" })).toBeDisabled();
    const title = within(form).getByRole("textbox", { name: "Title" });
    await user.clear(title);
    expect(within(form).getByRole("button", { name: "Done" })).toBeDisabled();
    await user.type(title, "Worker cache");
    await user.click(within(form).getByRole("combobox", { name: "Profile" }));
    await user.click(await screen.findByRole("option", { name: "explore" }));
    await user.click(within(form).getByRole("button", { name: "Done" }));
    await user.click(within(step).getByRole("button", { name: "Start 3 agents" }));
    await waitFor(() =>
      expect(app.mock.state.cardAnswers[0]?.answer).toMatchObject({
        agents: [
          {
            title: "Worker cache",
            brief: "Cache the list.",
            mode: "build",
            profile: "explore",
            owns: ["src/sw.ts"],
          },
          { title: "IndexedDB" },
          { title: "Timing" },
        ],
      }),
    );
    const [sent] = app.mock.state.cardAnswers;
    const first = sent?.answer.kind === "build" ? sent.answer.agents?.[0] : undefined;
    expect(first).not.toHaveProperty("model");
    expect(first).not.toHaveProperty("skills");
  });

  it("asks what to do with the agents that wait for a removed one", async () => {
    const { app, user, step } = await review();
    await user.click(within(step).getByRole("button", { name: "Remove Service worker" }));
    expect(within(step).getByRole("group", { name: /“Timing” waits for/ })).toBeVisible();
    await user.click(within(step).getByRole("button", { name: "Keep, don’t wait" }));
    await user.click(await screen.findByRole("button", { name: "Start 2 agents" }));
    await waitFor(() =>
      expect(app.mock.state.cardAnswers[0]?.answer).toMatchObject({
        // What it still waits for moved up in the list.
        agents: [{ title: "IndexedDB" }, { title: "Timing", dependsOn: [0] }],
      }),
    );
  });

  it("removes the agents that wait along with it", async () => {
    const { user, step } = await review();
    await user.click(within(step).getByRole("button", { name: "Remove IndexedDB" }));
    await user.click(within(step).getByRole("button", { name: "Remove it too" }));
    expect(await screen.findByRole("region", { name: "Split into 1 agent" })).toBeVisible();
    // The last one stays: Not now is how to start none.
    expect(screen.getByRole("button", { name: "Remove Service worker" })).toBeDisabled();
  });

  it("asks about uncommitted files before the agents start, and Back keeps the edits", async () => {
    const { app, user, step } = await review();
    const file = { path: "src/a.ts", change: "modified", added: 4, removed: 1 } as const;
    app.mock.state.checkout = { ...app.mock.state.checkout, files: [file], total: 1 };
    await user.click(within(step).getByRole("button", { name: "Remove Timing" }));
    await user.click(screen.getByRole("button", { name: "Start 2 agents" }));
    await screen.findByRole("region", { name: "You have 1 uncommitted file" });
    await user.click(screen.getByRole("button", { name: "Back" }));
    await user.click(await screen.findByRole("button", { name: "Start 2 agents" }));
    await user.click(await screen.findByRole("radio", { name: /Start without them/ }));
    await user.click(screen.getByRole("button", { name: "Start building" }));
    await waitFor(() =>
      expect(app.mock.state.cardAnswers[0]?.answer).toMatchObject({
        choice: "split",
        uncommitted: { kind: "leave" },
        agents: [{ title: "Service worker" }, { title: "IndexedDB" }],
      }),
    );
  });

  it("opens on the review when a split is all it offers", async () => {
    openWith({ options: ["split"], recommended: "split", split: SPLIT });
    const step = await screen.findByRole("region", { name: "Split into 3 agents" });
    expect(within(step).getByText("It touches the sync code.")).toBeVisible();
    expect(within(step).getByRole("button", { name: "Not now" })).toBeVisible();
  });
});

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
