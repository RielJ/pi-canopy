import { inProject, renderApp } from "@/app/render-app";
import { threadView, userEntry } from "@/mocks/thread-fixtures";
import type { ApprovalCard, AskCard, DecisionCard } from "@pi-canopy/shared/cards/cards";
import type { NeedsYouView, OpenNeedsYouItem } from "@pi-canopy/shared/needs-you/needs-you";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const HEAD = "root-1";
const NODE = "t-store";
const TITLES: Record<string, string> = { [HEAD]: "Rewrite the hosts", [NODE]: "run store" };

const ask: AskCard = {
  kind: "ask",
  key: "ask:1",
  askId: "1",
  question: "Which region do we deploy to?",
  askKind: "product",
  toTitle: "you",
};
const nodeAsk: AskCard = { ...ask, key: "ask:2", askId: "2", question: "Which table?" };
const approval: ApprovalCard = {
  kind: "approval",
  key: "card:7",
  id: "7",
  grants: ["15m", "untilDone"],
  callId: "c7",
  tool: "bash",
  reason: '"rm" is not on the allowlist.',
  detail: "rm -rf dist",
};

const from = (threadId: string, card: DecisionCard): OpenNeedsYouItem => ({
  node: { threadId, title: TITLES[threadId] ?? "", viaTitles: [] },
  askedAt: 10,
  card,
});

async function openPage(
  threadId: string,
  { cards = [], ...view }: Partial<NeedsYouView> & { cards?: DecisionCard[] },
) {
  const app = renderApp({
    path: inProject(`/r/${HEAD}/t/${threadId}`),
    api: {
      signedIn: true,
      threadViews: {
        [threadId]: threadView({ entries: [userEntry(1, "Start"), userEntry(20, "Oslo")], cards }),
      },
      needsYou: { [threadId]: { open: [], answered: [], ...view } },
    },
  });
  server = app.server;
  await screen.findByText("Start");
  return { app, user: userEvent.setup() };
}

const DOCK = { name: "Waiting on you in this tree" };
const dock = async () => within(await screen.findByRole("region", DOCK));

describe("a thread's own question to the user, on its own page", () => {
  it.each([HEAD, NODE])("shows on %s and sends the answer to it", async (threadId) => {
    const { app, user } = await openPage(threadId, { open: [from(threadId, ask)] });
    const own = await dock();
    expect(own.getByText(ask.question)).toBeVisible();
    expect(own.getByRole("tab", { name: /^This chat/ })).toBeVisible();
    expect(own.getByText("Goes to this chat")).toBeVisible();
    expect(own.queryByRole("link", { name: "Open node" })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Message text" })).toBeEnabled();

    await user.type(own.getByRole("textbox"), "Oslo");
    await user.click(own.getByRole("button", { name: "Send to this chat" }));
    await waitFor(() =>
      expect(app.mock.state.askCalls).toEqual([
        expect.objectContaining({ threadId, askId: "1", answer: "Oslo" }),
      ]),
    );
    await waitFor(() => expect(screen.queryByRole("region", DOCK)).toBeNull());
  });

  it("shows beside the questions of the nodes below, which keep their link", async () => {
    const { user } = await openPage(HEAD, { open: [from(HEAD, ask), from(NODE, nodeAsk)] });
    const both = await dock();
    expect(both.getByText("2 waiting")).toBeVisible();
    expect(both.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "This chat1",
      "run store1",
    ]);
    await user.click(both.getByRole("tab", { name: /run store/ }));
    expect(both.getByText("Goes to run store")).toBeVisible();
    expect(both.getByRole("link", { name: "Open node" })).toBeVisible();
  });

  it("hides the input of one that was meant for an agent", async () => {
    await openPage(HEAD, { open: [from(HEAD, { ...ask, meantFor: "schema owner" })] });
    const own = await dock();
    expect(own.getByText("Meant for schema owner, which can't answer now")).toBeVisible();
    expect(own.queryByRole("textbox")).toBeNull();
    expect(own.getByRole("button", { name: "Answer it myself" })).toBeVisible();
  });

  it("leaves the thread's own approval to the stepper", async () => {
    await openPage(HEAD, {
      open: [from(HEAD, approval), from(HEAD, ask)],
      cards: [approval, ask],
    });
    const own = await dock();
    expect(own.getByText("1 waiting")).toBeVisible();
    expect(own.queryByText(/rm -rf dist/)).toBeNull();
    expect(screen.getAllByRole("button", { name: "Approve" })).toHaveLength(1);
  });

  it("adds no answered row, because the answer is already a message in this chat", async () => {
    const answer = { text: "Oslo", answeredAt: 20, answeredFrom: HEAD };
    await openPage(HEAD, {
      answered: [
        { ...from(HEAD, ask), answer },
        { ...from(NODE, nodeAsk), answer: { ...answer, text: "runs" } },
      ],
    });
    const below = (await screen.findAllByText("Which table?"))[0]?.closest("details");
    expect(below).toHaveTextContent("run store");
    expect(screen.queryByText(ask.question)).toBeNull();
    expect(screen.getAllByText("Oslo")).toHaveLength(1);
  });
});
