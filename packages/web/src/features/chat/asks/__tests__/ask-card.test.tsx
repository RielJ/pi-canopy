import { inProject, renderApp } from "@/app/render-app";
import { sampleData } from "@/mocks/fixtures";
import type { OpenAskView } from "@pi-canopy/shared/contract/canopy-tools/messaging";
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

const ASK: OpenAskView = {
  askId: "t-auth:ask-1",
  question: "Which token names does the theme use?",
  kind: "code",
  toId: "t-docs",
  toTitle: "Port the docs",
};

function open(ask: OpenAskView) {
  const data = sampleData(Date.now());
  const app = renderApp({
    path: inProject(`/r/root-canopy/t/${THREAD}`),
    api: { signedIn: true, ...data, asks: { [THREAD]: ask } },
  });
  server = app.server;
  return app;
}

async function card() {
  return within(await screen.findByRole("region", { name: /Waiting on Port the docs/ }));
}

describe("an open ask between nodes", () => {
  it("renders the question's markdown", async () => {
    open({ ...ASK, question: "Which tokens does `theme.css` use?\n\n- colors\n- spacing" });
    const pending = await card();
    expect(pending.getByText("theme.css", { selector: "code, button" })).toBeInTheDocument();
    expect(pending.getAllByText(/^(colors|spacing)$/)).toHaveLength(2);
  });

  it("shows who it waits on and the question", async () => {
    open(ASK);
    const pending = await card();
    expect(pending.getByText(ASK.question)).toBeInTheDocument();
    expect(pending.getByRole("button", { name: "Answer" })).toBeDisabled();
  });

  it("posts the user's answer, and the card leaves once the ask closes", async () => {
    const app = open(ASK);
    const pending = await card();
    await userEvent.type(pending.getByRole("textbox", { name: /Your answer/ }), "Use --color-*.");
    await userEvent.click(pending.getByRole("button", { name: "Answer" }));
    await waitFor(() =>
      expect(app.mock.state.askCalls).toEqual([
        expect.objectContaining({ threadId: THREAD, askId: ASK.askId, answer: "Use --color-*." }),
      ]),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("region", { name: /Waiting on Port the docs/ }),
      ).not.toBeInTheDocument(),
    );
  });
});
