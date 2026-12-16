import { renderApp } from "@/app/render-app";
import {
  assistantEntry,
  assistantMessage,
  threadView,
  toolResultEntry,
  userEntry,
} from "@/mocks/thread-fixtures";
import type { BackgroundRunView } from "@pi-canopy/shared/background-runs/background-run";
import { screen, within } from "@testing-library/react";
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

function openThread(runs: BackgroundRunView[], details: Record<string, unknown>) {
  const app = renderApp({
    path: `/r/root-1/t/${THREAD}`,
    api: {
      signedIn: true,
      backgroundRuns: { [THREAD]: runs },
      threadViews: {
        [THREAD]: threadView({
          entries: [
            userEntry(1, "plan it"),
            assistantEntry(
              2,
              assistantMessage({
                content: [
                  { type: "text", text: "Asking four planners." },
                  { type: "toolCall", id: "c1", name: "plan_multi", arguments: { task: "x" } },
                ],
                stopReason: "toolUse",
              }),
            ),
            toolResultEntry(3, {
              toolCallId: "c1",
              toolName: "plan_multi",
              text: "Started in the background.",
              details,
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
