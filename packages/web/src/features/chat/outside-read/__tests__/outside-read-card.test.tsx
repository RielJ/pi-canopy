import { renderApp } from "@/app/render-app";
import { finishedCall, toolCall } from "@/mocks/row-builder";
import { assistantEntry, threadView, userEntry } from "@/mocks/thread-fixtures";
import { OUTSIDE_READ_REQUEST_KIND } from "@pi-canopy/shared/contract/threads/outside-read";
import type { TranscriptRow } from "@pi-canopy/shared/contract/transcript/transcript-rows";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const THREAD = "thread-1";
const DIR = "/Users/sam/code/billing-service/node_modules/@acme/payments-sdk/dist";
const PATH = `${DIR}/client.d.ts`;

/** A reply whose `read` call got an outside-read request back. */
function requestEntries(id: number, callId: string, dir = DIR, path = PATH): TranscriptRow[] {
  return [
    assistantEntry(id, {
      parts: [
        finishedCall(
          // Until CP3b the web reads the request from the call's arguments.
          toolCall({
            id: callId,
            name: "read",
            args: { kind: OUTSIDE_READ_REQUEST_KIND, path, dir },
          }),
          { text: `${path} is outside the repo. The user sees a request to allow reading ${dir}.` },
        ),
      ],
      turnEnd: true,
    }),
  ];
}

function openThread(entries: readonly TranscriptRow[]) {
  const app = renderApp({
    path: `/r/root-1/t/${THREAD}`,
    api: { signedIn: true, threadViews: { [THREAD]: threadView({ entries }) } },
  });
  server = app.server;
  return app;
}

/** The card for `dir`; Virtuoso hides rows from role queries, so find by its data-role. */
async function card(): Promise<HTMLElement> {
  return waitFor(() => {
    const found = document.querySelector("[data-row-key] [data-role=outside-read]");
    if (!(found instanceof HTMLElement)) throw new Error("no outside-read card yet");
    return found;
  });
}

describe("an outside-read request in the transcript", () => {
  it("asks to allow the folder, shows the asked path, and offers Allow and Deny", async () => {
    openThread([userEntry(1, "How does the SDK retry?"), ...requestEntries(2, "c1")]);
    const pending = await card();
    expect(pending).toHaveTextContent(`Allow reading ${DIR}?`);
    expect(pending).toHaveTextContent(PATH);
    const label = document.getElementById(pending.getAttribute("aria-labelledby") ?? "");
    expect(label).toHaveTextContent(`Allow reading ${DIR}?`);
    expect(within(pending).getByText("Allow for this thread")).toBeEnabled();
    expect(within(pending).getByText("Deny")).toBeEnabled();
    // The generic tool row for `read` is replaced by the card.
    expect(screen.queryByText("read", { selector: "[data-row-key] button *" })).toBeNull();
  });

  it("shows an allowed request as one line with no buttons", async () => {
    openThread([
      userEntry(1, "How does the SDK retry?"),
      ...requestEntries(2, "c1"),
      userEntry(4, `Allowed reading ${DIR}.`),
    ]);
    const decided = await card();
    expect(decided).toHaveAttribute("data-decision", "allow");
    expect(decided).toHaveTextContent(`Allowed reading ${DIR}`);
    expect(decided.querySelector("button")).toBeNull();
  });

  it("shows a denied request as one line with no buttons", async () => {
    openThread([
      userEntry(1, "How does the SDK retry?"),
      ...requestEntries(2, "c1"),
      userEntry(4, `Denied reading ${DIR}.`),
    ]);
    const decided = await card();
    expect(decided).toHaveAttribute("data-decision", "deny");
    expect(decided).toHaveTextContent(`Denied reading ${DIR}`);
    expect(decided.querySelector("button")).toBeNull();
  });

  it("keeps the buttons when the next message is not a decision", async () => {
    openThread([
      userEntry(1, "How does the SDK retry?"),
      ...requestEntries(2, "c1"),
      userEntry(4, "Never mind, look in the repo instead."),
    ]);
    const pending = await card();
    expect(within(pending).getByText("Deny")).toBeEnabled();
  });

  it("Allow posts the folder with the tool call id, then the card turns into its outcome", async () => {
    const app = openThread([userEntry(1, "How does the SDK retry?"), ...requestEntries(2, "c1")]);
    const pending = await card();
    await userEvent.click(within(pending).getByText("Allow for this thread"));
    await waitFor(() =>
      expect(app.mock.state.outsideReads).toEqual([
        { threadId: THREAD, requestId: "c1", dir: DIR, decision: "allow" },
      ]),
    );
    await waitFor(() =>
      expect(document.querySelector("[data-role=outside-read]")).toHaveAttribute(
        "data-decision",
        "allow",
      ),
    );
    // The mock sends the decision message the way the server does.
    await waitFor(() => {
      const rows = [...document.querySelectorAll("[data-row-key]")].map((r) => r.textContent);
      expect(rows.some((text) => text?.includes(`Allowed reading ${DIR}.`))).toBe(true);
    });
  });

  it("Deny posts a deny decision", async () => {
    const app = openThread([userEntry(1, "How does the SDK retry?"), ...requestEntries(2, "c1")]);
    const pending = await card();
    await userEvent.click(within(pending).getByText("Deny"));
    await waitFor(() =>
      expect(app.mock.state.outsideReads).toEqual([
        { threadId: THREAD, requestId: "c1", dir: DIR, decision: "deny" },
      ]),
    );
    await waitFor(() =>
      expect(document.querySelector("[data-role=outside-read]")).toHaveAttribute(
        "data-decision",
        "deny",
      ),
    );
  });

  it("shows a refused request inline and keeps the buttons", async () => {
    const app = renderApp({
      path: `/r/root-1/t/${THREAD}`,
      api: {
        signedIn: true,
        threadViews: {
          [THREAD]: threadView({
            entries: [userEntry(1, "How does the SDK retry?"), ...requestEntries(2, "c1")],
          }),
        },
      },
    });
    server = app.server;
    const pending = await card();
    // The mock answers 404 for a thread it has no view for.
    delete app.mock.state.threadViews[THREAD];
    await userEvent.click(within(pending).getByText("Deny"));
    expect(await within(pending).findByRole("alert")).toHaveTextContent(
      "Couldn't send your answer.",
    );
    expect(within(pending).getByText("Allow for this thread")).toBeEnabled();
  });
});
