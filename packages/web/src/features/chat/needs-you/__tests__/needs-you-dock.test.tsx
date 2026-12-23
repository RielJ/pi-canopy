import { inProject, renderApp } from "@/app/render-app";
import { threadView, userEntry } from "@/mocks/thread-fixtures";
import type { ApprovalCard, PromptCard } from "@pi-canopy/shared/cards/cards";
import type { NeedsYouView } from "@pi-canopy/shared/needs-you/needs-you";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const HEAD = "root-1";
const STORE = { threadId: "t-store", title: "run store", viaTitles: [] };
const PEEK = { threadId: "t-peek", title: "peek panel", viaTitles: ["run card"] };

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
const select = (id: string, title: string): PromptCard => ({
  kind: "prompt",
  key: `card:${id}`,
  id,
  origin: "harness",
  prompt: {
    kind: "select",
    title,
    options: [{ label: "SQLite" }, { label: "JSON file" }],
    multiSelect: false,
  },
  createdAt: 1,
});
const storeAsk = select("8", "Where do runs live?");
const peekAsk = select("9", "Which overlay?");

const VIEW: NeedsYouView = {
  open: [
    { node: STORE, askedAt: 10, card: approval },
    { node: STORE, askedAt: 11, card: storeAsk },
    { node: PEEK, askedAt: 12, card: peekAsk },
  ],
  answered: [],
};

/** Opens the HEAD's chat and sends it a Needs-you view. `answers`: each card answer's body. */
async function openHead(view: NeedsYouView) {
  const app = renderApp({
    path: inProject(`/r/${HEAD}/t/${HEAD}`),
    api: {
      signedIn: true,
      threadViews: {
        [HEAD]: threadView({ entries: [userEntry(1, "Rewrite the hosts")] }),
        [STORE.threadId]: threadView({ entries: [], cards: [approval, storeAsk] }),
        [PEEK.threadId]: threadView({ entries: [], cards: [peekAsk] }),
      },
    },
  });
  server = app.server;
  const answers: unknown[] = [];
  app.server.events.on("request:start", async ({ request }) => {
    if (request.method === "POST" && request.url.includes("/cards/")) {
      answers.push(await request.clone().json());
    }
  });
  const push = (next: NeedsYouView) =>
    act(() =>
      app.mock.state.sockets.forEach((socket) =>
        socket.send({ type: "thread.needsYou", id: HEAD, view: next }),
      ),
    );
  await screen.findByText("Rewrite the hosts");
  push(view);
  return { answers, push, user: userEvent.setup() };
}

const dock = () => screen.findByRole("region", { name: "Waiting on you in this tree" });

describe("the Needs-you dock", () => {
  it("shows one tab per node and leaves the composer free", async () => {
    await openHead(VIEW);
    const region = await dock();
    expect(within(region).getByText("3 waiting")).toBeVisible();
    const tabs = within(region).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["run store2", "run card › peek panel1"]);
    expect(screen.getByRole("textbox", { name: "Message text" })).toBeEnabled();
  });

  it("sends a node's answers together, as answered from the HEAD", async () => {
    const { answers, user } = await openHead(VIEW);
    const region = await dock();
    await user.click(within(region).getByRole("button", { name: "Deny" }));
    await user.type(within(region).getByLabelText("Tell run store why (optional)"), "Keep dist");
    await user.click(within(region).getByRole("radio", { name: "SQLite" }));
    expect(answers).toEqual([]);

    await user.click(within(region).getByRole("button", { name: "Send all 2 to run store" }));
    await waitFor(() =>
      expect(answers).toEqual([
        expect.objectContaining({
          answer: { kind: "approval", approve: false, note: "Keep dist" },
          from: HEAD,
        }),
        expect.objectContaining({ answer: { kind: "select", choices: ["SQLite"] }, from: HEAD }),
      ]),
    );
  });

  it("takes a decision back with Undo, before anything is sent", async () => {
    const { answers, user } = await openHead(VIEW);
    const region = await dock();
    await user.click(within(region).getByRole("button", { name: "Allow 15 min" }));
    await user.click(within(region).getByRole("button", { name: "Undo" }));
    expect(within(region).getByRole("button", { name: "Approve" })).toBeVisible();
    expect(within(region).getByRole("button", { name: "Send to run store" })).toBeDisabled();
    expect(answers).toEqual([]);
  });

  it("drops an ask answered elsewhere and keeps it as a row in the chat", async () => {
    const { push } = await openHead({ open: VIEW.open.slice(2), answered: [] });
    await dock();
    push({
      open: [],
      answered: [
        {
          node: PEEK,
          askedAt: 12,
          card: peekAsk,
          answer: { text: "JSON file", answeredAt: 20, answeredFrom: PEEK.threadId },
        },
      ],
    });
    await waitFor(() =>
      expect(screen.queryByRole("region", { name: "Waiting on you in this tree" })).toBeNull(),
    );
    const question = await screen.findAllByText("Which overlay?");
    const row = question[0]?.closest("details");
    expect(row).not.toBeNull();
    expect(row).not.toHaveAttribute("open");
    expect(row).toHaveTextContent("run card › peek panel");
    expect(row).toHaveTextContent("Answered on the node");
  });
});
