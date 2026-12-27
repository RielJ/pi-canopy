import { inProject, renderApp } from "@/app/render-app";
import { threadView, userEntry } from "@/mocks/thread-fixtures";
import type { AskCard } from "@pi-canopy/shared/cards/cards";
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
const PEEK = { threadId: "t-peek", title: "peek panel", viaTitles: [] };

const ask = (id: string, question: string, meantFor?: string): AskCard => ({
  kind: "ask",
  key: `ask:${id}`,
  askId: id,
  question,
  askKind: "code",
  toTitle: "you",
  ...(meantFor === undefined ? {} : { meantFor }),
});
const handedOver = ask("1", "Which table holds the runs?", "schema owner");
const forUser = ask("2", "Which name do users see?");
const elsewhere = ask("3", "Which overlay?", "design tokens");

const viewOf = (...cards: AskCard[]): NeedsYouView => ({
  open: cards.map((card, at) => ({ node: STORE, askedAt: at, card })),
  answered: [],
});

async function openHead(view: NeedsYouView) {
  const app = renderApp({
    path: inProject(`/r/${HEAD}/t/${HEAD}`),
    api: {
      signedIn: true,
      threadViews: { [HEAD]: threadView({ entries: [userEntry(1, "Rewrite the hosts")] }) },
      needsYou: { [HEAD]: view },
    },
  });
  server = app.server;
  const push = (next: NeedsYouView) =>
    act(() =>
      app.mock.state.sockets.forEach((socket) =>
        socket.send({ type: "thread.needsYou", id: HEAD, view: next }),
      ),
    );
  const dock = within(await screen.findByRole("region", { name: "Waiting on you in this tree" }));
  return { app, dock, push, user: userEvent.setup() };
}

const OPEN = { name: "Answer it myself" };
const FIELD = { name: "Your answer, in place of schema owner" };

describe("a question the user got in place of an agent", () => {
  it("says who asks and who it was meant for, counts as waiting, and hides its input", async () => {
    const { dock } = await openHead(viewOf(handedOver));
    expect(dock.getByText("1 waiting")).toBeVisible();
    expect(dock.getByText("Question from run store")).toBeVisible();
    expect(dock.getByText("Meant for schema owner, which can't answer now")).toBeVisible();
    expect(dock.getByText(handedOver.question)).toBeVisible();
    expect(dock.queryByRole("textbox")).toBeNull();
    expect(dock.queryByText(/the agent answers/)).toBeNull();
  });

  it("leaves a question meant for the user as it was", async () => {
    const { dock } = await openHead(viewOf(forUser));
    expect(dock.getByText("Question")).toBeVisible();
    expect(dock.getByRole("textbox", { name: "Your answer for run store" })).toBeVisible();
    expect(dock.queryByRole("button", OPEN)).toBeNull();
    expect(dock.queryByText(/Meant for/)).toBeNull();
  });

  it("opens from the keyboard with the focus in the input, and Cancel drops the answer", async () => {
    const { dock, user } = await openHead(viewOf(handedOver));
    dock.getByRole("button", OPEN).focus();
    await user.keyboard("{Enter}");
    expect(dock.getByRole("textbox", FIELD)).toHaveFocus();
    await user.keyboard("runs");
    expect(dock.getByRole("button", { name: "Send to run store" })).toBeEnabled();

    await user.click(dock.getByRole("button", { name: "Cancel" }));
    expect(dock.queryByRole("textbox")).toBeNull();
    expect(dock.getByRole("button", OPEN)).toHaveFocus();
    expect(dock.getByRole("button", { name: "Send to run store" })).toBeDisabled();
    await user.keyboard("{Enter}");
    expect(dock.getByRole("textbox", FIELD)).toHaveValue("");
  });

  it("sends the answer, and the answered row says who it was meant for", async () => {
    const { app, dock, user } = await openHead(viewOf(handedOver));
    await user.click(dock.getByRole("button", OPEN));
    await user.type(dock.getByRole("textbox", FIELD), "The runs table");
    await user.click(dock.getByRole("button", { name: "Send to run store" }));
    await waitFor(() =>
      expect(app.mock.state.askCalls).toEqual([
        expect.objectContaining({ threadId: HEAD, askId: "1", answer: "The runs table" }),
      ]),
    );
    expect(
      await screen.findByText("Meant for schema owner, which couldn't answer"),
    ).toBeInTheDocument();
  });

  it("keeps the typed text over an update, with its own question", async () => {
    const { dock, push, user } = await openHead(viewOf(handedOver));
    await user.click(dock.getByRole("button", OPEN));
    await user.type(dock.getByRole("textbox", FIELD), "The runs");
    const other = ask("0", "Which index?", "query planner");
    push(viewOf(other, { ...handedOver, question: "Which table holds the runs now?" }));

    expect(await dock.findByText("Which table holds the runs now?")).toBeVisible();
    expect(dock.getByRole("textbox")).toHaveAccessibleName(FIELD.name);
    expect(dock.getByRole("textbox")).toHaveValue("The runs");
    expect(dock.getByRole("textbox")).toHaveFocus();

    push(viewOf(other));
    await waitFor(() => expect(dock.queryByText(/holds the runs/)).toBeNull());
    expect(dock.queryByRole("textbox")).toBeNull();
  });

  it("keeps the typed text while another node's tab is open", async () => {
    const view = viewOf(handedOver);
    view.open.push({ node: PEEK, askedAt: 9, card: elsewhere });
    const { dock, user } = await openHead(view);
    await user.click(dock.getByRole("button", OPEN));
    await user.type(dock.getByRole("textbox", FIELD), "The runs");
    await user.click(dock.getByRole("tab", { name: /peek panel/ }));
    expect(dock.queryByRole("textbox")).toBeNull();
    await user.click(dock.getByRole("tab", { name: /run store/ }));
    expect(dock.getByRole("textbox", FIELD)).toHaveValue("The runs");
    expect(dock.getByRole("tab", { name: /run store/ })).toHaveFocus();
  });
});
