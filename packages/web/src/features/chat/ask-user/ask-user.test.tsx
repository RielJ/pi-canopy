import { renderApp } from "@/app/render-app";
import {
  assistantEntry,
  assistantMessage,
  threadView,
  toolResultEntry,
  userEntry,
} from "@/mocks/thread-fixtures";
import { screen } from "@testing-library/react";
import type { SetupServer } from "msw/node";
import { afterEach, describe, expect, it } from "vitest";

let server: SetupServer | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
});

const THREAD = "thread-1";
const QUESTION = "Which host should the docs go on: GitHub Pages or Cloudflare Pages?";

/** A reply that calls `ask_user` with `question`, then the tool's stored result. */
function askEntries(id: number, callId: string, question: string) {
  return [
    assistantEntry(
      id,
      assistantMessage({
        content: [
          { type: "text", text: "I need one decision first." },
          { type: "toolCall", id: callId, name: "ask_user", arguments: { question } },
        ],
        stopReason: "toolUse",
      }),
    ),
    toolResultEntry(id + 1, {
      toolCallId: callId,
      toolName: "ask_user",
      text: "The user sees your question. Stop here and do not answer it yourself.",
      details: { question },
    }),
  ];
}

function openThread(entries: readonly unknown[]) {
  const app = renderApp({
    path: `/r/root-1/t/${THREAD}`,
    api: { signedIn: true, threadViews: { [THREAD]: threadView({ entries }) } },
  });
  server = app.server;
}

/** The question block that holds `text`; Virtuoso hides rows from role queries, so find by text. */
async function questionBlock(text: string) {
  const question = await screen.findByText(text, { selector: "[data-row-key] *" });
  return question.closest("[data-role=question]");
}

describe("an ask_user call in the transcript (design review finding 2)", () => {
  it("shows the latest unanswered question as body text, labelled, and points to the composer", async () => {
    openThread([userEntry(1, "Set up the docs site."), ...askEntries(2, "c1", QUESTION)]);
    const block = await questionBlock(QUESTION);
    expect(block).not.toBeNull();
    if (!(block instanceof HTMLElement)) return;
    // Labelled for screen readers by its own heading.
    const labelId = block.getAttribute("aria-labelledby");
    expect(labelId).not.toBeNull();
    expect(document.getElementById(labelId ?? "")).toHaveTextContent("Question for you");
    expect(block).toHaveTextContent("Answer in the message box below.");
    // Not a collapsed tool row: the generic tool button for `ask_user` is gone.
    expect(screen.queryByText("ask_user", { selector: "[data-row-key] button *" })).toBeNull();
  });

  it("keeps an answered question but drops the pointer to the composer", async () => {
    openThread([
      userEntry(1, "Set up the docs site."),
      ...askEntries(2, "c1", QUESTION),
      userEntry(4, "Cloudflare Pages."),
    ]);
    const block = await questionBlock(QUESTION);
    expect(block).not.toBeNull();
    expect(block).not.toHaveTextContent("Answer in the message box below.");
  });

  it("points only the newest of two open questions to the composer", async () => {
    openThread([
      userEntry(1, "Set up the docs site."),
      ...askEntries(2, "c1", "First question?"),
      ...askEntries(4, "c2", QUESTION),
    ]);
    const older = await questionBlock("First question?");
    const newer = await questionBlock(QUESTION);
    expect(older).not.toHaveTextContent("Answer in the message box below.");
    expect(newer).toHaveTextContent("Answer in the message box below.");
  });
});
