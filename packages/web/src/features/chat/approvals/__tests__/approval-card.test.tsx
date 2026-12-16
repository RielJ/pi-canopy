import { inProject, renderApp } from "@/app/render-app";
import { sampleData } from "@/mocks/fixtures";
import { threadView } from "@/mocks/thread-fixtures";
import type { ApprovalCard } from "@pi-canopy/shared/contract/cards/cards";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const THREAD = "t-auth";

const PUSH: ApprovalCard = {
  kind: "approval",
  key: "card:7",
  id: "7",
  callId: "c7",
  tool: "bash",
  reason: "It changes a git remote.",
  detail: "git remote add up https://example.com/repo.git",
  grants: ["15m", "untilDone"],
};

function open(approvals: ApprovalCard[]) {
  const data = sampleData(Date.now());
  const app = renderApp({
    path: inProject(`/r/root-canopy/t/${THREAD}`),
    api: {
      signedIn: true,
      ...data,
      threadViews: {
        ...data.threadViews,
        [THREAD]: threadView({ entries: [], cards: approvals }),
      },
    },
  });
  server = app.server;
  return app;
}

async function card() {
  return within(await screen.findByRole("region", { name: /Allow bash\?/ }));
}

describe("a tool call waiting for approval", () => {
  it("shows the reason and the command, with Approve and Deny", async () => {
    open([PUSH]);
    const pending = await card();
    expect(pending.getByText(/It changes a git remote\./)).toBeInTheDocument();
    expect(pending.getByText(PUSH.detail)).toBeInTheDocument();
    expect(pending.getByRole("button", { name: "Approve" })).toBeEnabled();
    expect(pending.getByRole("button", { name: "Deny" })).toBeEnabled();
  });

  it("Deny posts the task id, and the card leaves once the call stops waiting", async () => {
    const app = open([PUSH]);
    const pending = await card();
    await userEvent.click(pending.getByRole("button", { name: "Deny" }));
    await waitFor(() =>
      expect(app.mock.state.approvalCalls).toEqual([
        expect.objectContaining({ threadId: THREAD, cardId: "7", approve: false }),
      ]),
    );
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: /Allow bash\?/ })).not.toBeInTheDocument(),
    );
  });

  it.each([
    { button: "Allow 15 min", grant: "15m" },
    { button: "Allow until done", grant: "untilDone" },
  ])("$button approves and posts a tree grant of $grant", async ({ button, grant }) => {
    const app = open([PUSH]);
    const pending = await card();
    await userEvent.click(pending.getByRole("button", { name: button }));
    await waitFor(() =>
      expect(app.mock.state.approvalCalls).toEqual([
        expect.objectContaining({ threadId: THREAD, cardId: "7", approve: true, grant }),
      ]),
    );
  });

  it("Always allow on a run call posts allowAlways; a call without argv has no such button", async () => {
    const run: ApprovalCard = {
      kind: "approval",
      key: "card:8",
      id: "8",
      callId: "c8",
      grants: [],
      tool: "run",
      reason: '"pnpm" is not on the allowlist.',
      detail: "pnpm --filter frontend test:unit",
      argv: ["pnpm", "--filter", "frontend", "test:unit"],
    };
    const app = open([run, { ...run, id: "9", key: "card:9", callId: "c9", argv: undefined }]);
    // The stepper shows one approval at a time; skip to the second, then come back.
    const first = within(await screen.findByRole("region", { name: /Allow run\?/ }));
    expect(first.getByRole("button", { name: "Always allow" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    const second = within(await screen.findByRole("region", { name: /Allow run\?/ }));
    expect(second.queryByRole("button", { name: "Always allow" })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Skip for now" }));
    await userEvent.click(await screen.findByRole("button", { name: "Review" }));
    const again = within(await screen.findByRole("region", { name: /Allow run\?/ }));
    await userEvent.click(again.getByRole("button", { name: "Always allow" }));
    await waitFor(() =>
      expect(app.mock.state.approvalCalls).toEqual([
        expect.objectContaining({
          threadId: THREAD,
          cardId: "8",
          approve: true,
          allowAlways: true,
        }),
      ]),
    );
  });

  it("offers no grant for a one-off tool such as merge_feature", async () => {
    open([{ ...PUSH, tool: "merge_feature", grants: [] }]);
    const pending = within(await screen.findByRole("region", { name: /Allow merge_feature\?/ }));
    expect(pending.getByRole("button", { name: "Approve" })).toBeEnabled();
    expect(pending.queryByRole("button", { name: "Allow 15 min" })).not.toBeInTheDocument();
    expect(pending.queryByRole("button", { name: "Allow until done" })).not.toBeInTheDocument();
  });

  it("a split lists its parts and answers with Split or Keep as one", async () => {
    const SPLIT: ApprovalCard = {
      kind: "approval",
      key: "card:9",
      id: "9",
      grants: [],
      callId: "c9",
      tool: "split_request",
      reason: "splits this request into 2 features, each with its own driver and tree",
      detail: "Offline sync (stays here)\nReceipt printer → new driver",
    };
    const app = open([SPLIT]);
    const pending = within(
      await screen.findByRole("region", { name: /Split this request into 2 features\?/ }),
    );
    const items = pending.getAllByRole("listitem").map((item) => item.textContent);
    expect(items).toEqual(["Offline sync stays in this thread", "Receipt printer new driver"]);
    expect(pending.queryByRole("button", { name: "Allow 15 min" })).not.toBeInTheDocument();
    expect(pending.getByRole("button", { name: "Keep as one" })).toBeEnabled();
    await userEvent.click(pending.getByRole("button", { name: "Split" }));
    await waitFor(() =>
      expect(app.mock.state.approvalCalls).toEqual([
        expect.objectContaining({ threadId: THREAD, cardId: "9", approve: true }),
      ]),
    );
  });

  it("shows nothing when no call waits", async () => {
    open([]);
    await screen.findByRole("heading", { name: /Cookie sessions/ });
    expect(screen.queryByRole("button", { name: "Approve" })).not.toBeInTheDocument();
  });
});
