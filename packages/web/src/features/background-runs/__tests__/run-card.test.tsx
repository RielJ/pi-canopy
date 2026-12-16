import { renderApp } from "@/app/render-app";
import { finishedCall, textPart, toolCall } from "@/mocks/row-builder";
import { assistantEntry, threadView, type ThreadView, userEntry } from "@/mocks/thread-fixtures";
import type { BackgroundRunView } from "@pi-canopy/shared/background-runs/background-run";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { memberFileKey, type MockMemberFiles } from "@/mocks/background-runs-mock";
import { memberThreadId } from "@pi-canopy/shared/background-runs/background-run";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const THREAD = "pt_00000000-0000-0000-0000-000000000002";
const RUN_ID = "plan-1";

function member(key: string, overrides: Partial<BackgroundRunView["members"][number]> = {}) {
  return {
    key,
    label: `Plan ${key}`,
    model: "anthropic/claude-opus-5-5",
    status: "running",
    followups: 0,
    tokens: 12_000,
    cost: 0.25,
    startedAt: 1_700_000_000_000,
    updatedAt: 1_700_000_030_000,
    lastLine: `${key} reads the session registry`,
    hasOutput: false,
    hasPrompt: true,
    ...overrides,
  } satisfies BackgroundRunView["members"][number];
}

function run(members: BackgroundRunView["members"]): BackgroundRunView {
  return {
    runId: RUN_ID,
    kind: "plan",
    task: "Rewrite canopy hosts on pi SDK",
    createdAt: 1_700_000_000_000,
    members,
  };
}

function openThread(
  runs: BackgroundRunView[],
  /** What the call started: a run, or (with `key`) a follow-up to one member, which has no card. */
  started: { run: string; key?: string },
  extra: { memberFiles?: MockMemberFiles; memberViews?: Record<string, ThreadView> } = {},
) {
  const app = renderApp({
    path: `/r/root-1/t/${THREAD}`,
    api: {
      signedIn: true,
      backgroundRuns: { [THREAD]: runs },
      memberFiles: extra.memberFiles,
      threadViews: {
        ...extra.memberViews,
        [THREAD]: threadView({
          entries: [
            userEntry(1, "plan it"),
            assistantEntry(2, {
              parts: [
                textPart("Asking four planners."),
                finishedCall(
                  toolCall({
                    id: "c1",
                    name: "plan_multi",
                    args: { task: "x" },
                    ...(started.key === undefined ? { backgroundRunId: started.run } : {}),
                  }),
                  { text: "Started in the background." },
                ),
              ],
              turnEnd: true,
            }),
          ],
        }),
      },
    },
  });
  server = app.server;
  return app;
}

describe("a background run", () => {
  it("draws its card at the call that started it, with a member per row", async () => {
    openThread([run([member("A"), member("B", { status: "done" })])], { run: RUN_ID });
    const card = await screen.findByRole("region", { name: "plan_multi run" });
    expect(within(card).getByText("Plan A")).toBeVisible();
    expect(within(card).getByText("A reads the session registry")).toBeVisible();
    expect(within(card).getByText("1 done · 1 running")).toBeVisible();
  });

  it("shows on the status line above the composer while a member runs", async () => {
    openThread([run([member("A"), member("B")])], { run: RUN_ID });
    const status = await screen.findByRole("navigation", { name: "Waiting in the chat" });
    expect(within(status).getByRole("button", { name: "plan_multi, 0/2 finished" })).toBeVisible();
  });

  it("leaves the status line once every member finished", async () => {
    openThread([run([member("A", { status: "done" })])], { run: RUN_ID });
    await screen.findByRole("region", { name: "plan_multi run" });
    expect(screen.queryByRole("navigation", { name: "Waiting in the chat" })).toBeNull();
  });

  it("draws no card for a follow-up to one member", async () => {
    openThread([run([member("A")])], { run: RUN_ID, key: "A" });
    await screen.findByText("Asking four planners.");
    expect(screen.queryByRole("region", { name: "plan_multi run" })).toBeNull();
  });
});

describe("the peek overlay", () => {
  const runs = () => [
    run([
      member("A", { status: "done", hasOutput: true, tools: "read, fffind" }),
      member("B", { status: "done", hasOutput: true }),
    ]),
  ];
  const files: MockMemberFiles = {
    [memberFileKey(RUN_ID, "A", "output")]: "## Plan A\n\nSplit the host first.",
    [memberFileKey(RUN_ID, "B", "output")]: "## Plan B\n\nStart with the store.",
    [memberFileKey(RUN_ID, "A", "prompt")]: "Plan the host rewrite.",
  };

  it("opens on a finished member's output and switches to its prompt and tools", async () => {
    openThread(runs(), { run: RUN_ID }, { memberFiles: files });
    const user = userEvent.setup();
    const card = await screen.findByRole("region", { name: "plan_multi run" });
    await user.click(within(card).getByRole("button", { name: /^Peek Plan A/ }));

    const peek = await screen.findByRole("dialog", { name: "plan_multi run" });
    expect(within(peek).getByRole("tab", { name: "Plan A, done" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await within(peek).findByText("Split the host first.")).toBeVisible();

    await user.click(within(peek).getByRole("tab", { name: "Prompt" }));
    expect(await within(peek).findByText("Plan the host rewrite.")).toBeVisible();
    const tools = within(peek).getByRole("region", { name: "Tools allowed" });
    expect(
      within(tools)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["read", "fffind"]);
  });

  it("reads a member's output afresh once it finishes, even if the last poll found none", async () => {
    const app = openThread([run([member("A")])], { run: RUN_ID });
    const user = userEvent.setup();
    const card = await screen.findByRole("region", { name: "plan_multi run" });
    await user.click(within(card).getByRole("button", { name: /^Peek Plan A/ }));
    const peek = await screen.findByRole("dialog", { name: "plan_multi run" });
    await user.click(within(peek).getByRole("tab", { name: "Output" }));
    expect(await within(peek).findByText("No output yet.")).toBeVisible();

    // The member finishes and writes its output; the run list notices before the file poll does.
    app.mock.state.memberFiles[memberFileKey(RUN_ID, "A", "output")] = "## Plan A\n\nDone late.";
    app.mock.state.backgroundRuns[THREAD] = [
      run([member("A", { status: "done", hasOutput: true })]),
    ];
    expect(await within(peek).findByText("Done late.", {}, { timeout: 5000 })).toBeVisible();
    expect(within(peek).queryByText("This member wrote no output.")).toBeNull();
  });

  it("streams a member's transcript from its own thread", async () => {
    const memberId = memberThreadId({ owner: THREAD, runId: RUN_ID, key: "A" });
    const app = openThread(
      [run([member("A")])],
      { run: RUN_ID },
      { memberViews: { [memberId]: threadView({ entries: [userEntry(1, "Plan the host.")] }) } },
    );
    const user = userEvent.setup();
    const card = await screen.findByRole("region", { name: "plan_multi run" });
    await user.click(within(card).getByRole("button", { name: /^Peek Plan A/ }));
    await screen.findByRole("dialog", { name: "plan_multi run" });
    // jsdom gives the overlay's scroller no size, so Virtuoso draws no rows here; the
    // background-runs journey checks the rows in a browser.
    await waitFor(() =>
      expect(app.mock.state.sockets.some((socket) => socket.subscribed.has(memberId))).toBe(true),
    );
  });

  it("compares outputs side by side, and Esc returns to the chat", async () => {
    const app = openThread(runs(), { run: RUN_ID }, { memberFiles: files });
    const user = userEvent.setup();
    const card = await screen.findByRole("region", { name: "plan_multi run" });
    await user.click(within(card).getByRole("button", { name: "Compare" }));

    const peek = await screen.findByRole("dialog", { name: "plan_multi run" });
    expect(await within(peek).findByText("Split the host first.")).toBeVisible();
    expect(await within(peek).findByText("Start with the store.")).toBeVisible();
    expect(app.router.state.location.search).toMatchObject({ run: RUN_ID, peek: "compare" });

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "plan_multi run" })).toBeNull(),
    );
  });
});
