import { inProject, renderApp } from "@/app/render-app";
import { sampleData } from "@/mocks/fixtures";
import { threadView, userEntry } from "@/mocks/thread-fixtures";
import type { Card } from "@pi-canopy/shared/engine/cards";
import type { PendingApproval } from "@pi-canopy/shared/threads/approval";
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
  const app = renderApp({
    path: `/r/root-1/t/${THREAD}`,
    api: {
      signedIn: true,
      // The mock answers cards from this list, whoever owns them.
      terminalCards: [...cards],
      threadViews: { [THREAD]: threadView({ entries: [userEntry(1, "ship it")] }) },
    },
  });
  server = app.server;
  return app;
}

describe("a pi node's dialog cards", () => {
  // CP3b: the stepper reads `state.cards` (contract DecisionCards), which a pi node's dialogs do
  // not reach yet (`cardsOf(undefined)` in decision-stepper.tsx), so no card shows.
  // oxlint-disable-next-line vitest/no-disabled-tests -- CP3b
  it.skip("replace the composer and send the answer", async () => {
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

const DURABLE = "t-auth";
const RUN: PendingApproval = {
  taskId: 7,
  callId: "c7",
  tool: "run",
  reason: '"rm" is not on the allowlist.',
  detail: "rm -rf packages/server/dist",
  argv: ["rm", "-rf", "packages/server/dist"],
};
const EDIT: PendingApproval = {
  taskId: 8,
  callId: "c8",
  tool: "edit",
  reason: "It edits a file outside the node's owns.",
  detail: "packages/shared/src/features/threads/thread.ts",
};

function openApprovals(approvals: PendingApproval[]) {
  const app = renderApp({
    path: inProject(`/r/root-canopy/t/${DURABLE}`),
    api: { signedIn: true, ...sampleData(Date.now()), approvals: { [DURABLE]: approvals } },
  });
  server = app.server;
  return app;
}

const stepper = () => screen.findByRole("region", { name: "Agent is waiting" });
const markers = () => screen.findByRole("list", { name: "Waiting on you" });

describe("decision mode", () => {
  it("shows one approval at a time and Skip for now moves to the next", async () => {
    openApprovals([RUN, EDIT]);
    const first = within(await stepper());
    expect(first.getByText(/1 of 2/)).toBeVisible();
    expect(first.getByRole("region", { name: /Allow run\?/ })).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Message text" })).toBeNull();

    await userEvent.click(first.getByRole("button", { name: "Skip for now" }));
    const second = within(await stepper());
    expect(second.getByText(/2 of 2/)).toBeVisible();
    expect(second.getByRole("region", { name: /Allow edit\?/ })).toBeVisible();
  });

  it("Write instead brings the composer back and Review reopens the stepper", async () => {
    openApprovals([RUN, EDIT]);
    await userEvent.click(within(await stepper()).getByRole("button", { name: "Write instead" }));
    expect(await screen.findByRole("textbox", { name: "Message text" })).toBeVisible();
    expect(screen.getByText(/2 waiting on you/)).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Review" }));
    expect(within(await stepper()).getByText(/1 of 2/)).toBeVisible();
  });

  it("leaves a one-line marker per item at the source that opens the stepper on it", async () => {
    openApprovals([RUN, EDIT]);
    const list = within(await markers());
    expect(
      list.getByRole("button", { name: /Wants to run rm -rf packages\/server\/dist/ }),
    ).toBeVisible();
    const edit = list.getByRole("button", { name: /Wants to edit thread\.ts/ });

    await userEvent.click(within(await stepper()).getByRole("button", { name: "Write instead" }));
    await userEvent.click(edit);
    expect(within(await stepper()).getByRole("region", { name: /Allow edit\?/ })).toBeVisible();
  });

  it("turns a resolved item into a receipt", async () => {
    const app = openApprovals([RUN]);
    await userEvent.click(within(await stepper()).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(app.mock.state.approvalCalls).toHaveLength(1));
    const receipt = await screen.findByText(/^Approved run/);
    expect(receipt.closest("[data-decision-receipt]")).not.toBeNull();
    // The stepper leaves with its last item, and the composer is back.
    expect(await screen.findByRole("textbox", { name: "Message text" })).toBeVisible();
  });
});
