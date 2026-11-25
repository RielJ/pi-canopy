import { renderApp } from "@/app/render-app";
import {
  assistantEntry,
  assistantMessage,
  threadView,
  toolResultEntry,
  userEntry,
} from "@/mocks/thread-fixtures";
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
  return app;
}

const option = (label: string, description = `${label} means this.`) => ({ label, description });
const LIBRARY = {
  question: "Which date library should we use?",
  header: "Library",
  options: [option("date-fns (Recommended)"), option("dayjs")],
};
const FEATURES = {
  question: "Which features do you need?",
  header: "Features",
  options: [option("Parse"), option("Format"), option("Zones")],
  multiSelect: true,
};

/** A reply that calls `ask_user_question` with `questions`, then the stored result. */
function structuredEntries(id: number, callId: string, questions: readonly object[]) {
  const parsed = questions.map((each) => ({ multiSelect: false, ...each }));
  return [
    assistantEntry(
      id,
      assistantMessage({
        content: [
          { type: "toolCall", id: callId, name: "ask_user_question", arguments: { questions } },
        ],
        stopReason: "toolUse",
      }),
    ),
    toolResultEntry(id + 1, {
      toolCallId: callId,
      toolName: "ask_user_question",
      text: "The user sees your question. Stop here.",
      details: { questions: parsed },
    }),
  ];
}

/** The option button whose label is `label`, inside `block`. */
function optionButton(block: HTMLElement, label: string): HTMLElement {
  const button = within(block).getByText(label).closest("button");
  if (button === null) throw new Error(`no button for ${label}`);
  return button;
}

async function cardOf(text: string): Promise<HTMLElement> {
  const block = await questionBlock(text);
  if (!(block instanceof HTMLElement)) throw new Error(`no question card for ${text}`);
  return block;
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

  it("shows each structured question's header and one button per option", async () => {
    openThread([userEntry(1, "Pick a library."), ...structuredEntries(2, "c1", [LIBRARY])]);
    const block = await cardOf(LIBRARY.question);
    expect(block).toHaveTextContent("Library");
    for (const each of LIBRARY.options) {
      const button = optionButton(block, each.label);
      expect(button).toHaveTextContent(each.description);
    }
    expect(within(block).getByText("Type my own answer")).toBeInTheDocument();
    // One single-select question sends on tap: no Send answers button.
    expect(within(block).queryByText("Send answers")).toBeNull();
  });

  it("moves focus to the composer from Type my own answer", async () => {
    openThread([userEntry(1, "Pick a library."), ...structuredEntries(2, "c1", [LIBRARY])]);
    const block = await cardOf(LIBRARY.question);
    await userEvent.click(within(block).getByText("Type my own answer"));
    expect(document.activeElement).toBe(await screen.findByLabelText("Message text"));
  });

  it("sends one single-select answer on tap, in the answer format", async () => {
    const { mock } = openThread([
      userEntry(1, "Pick a library."),
      ...structuredEntries(2, "c1", [LIBRARY]),
    ]);
    const block = await cardOf(LIBRARY.question);
    await userEvent.click(optionButton(block, "dayjs"));
    await waitFor(() => expect(mock.state.sentMessages).toHaveLength(1));
    expect(mock.state.sentMessages[0]).toMatchObject({
      threadId: THREAD,
      text: `"${LIBRARY.question}"="dayjs"`,
    });
  });

  it("sends several answers with Send answers once every question has one", async () => {
    const { mock } = openThread([
      userEntry(1, "Plan the dates work."),
      ...structuredEntries(2, "c1", [LIBRARY, FEATURES]),
    ]);
    const block = await cardOf(LIBRARY.question);
    const sendButton = within(block).getByText("Send answers").closest("button");
    expect(sendButton).toBeDisabled();
    // Single-select: another tap replaces the choice.
    await userEvent.click(optionButton(block, "dayjs"));
    await userEvent.click(optionButton(block, "date-fns (Recommended)"));
    expect(sendButton).toBeDisabled();
    // Multi-select: taps toggle.
    await userEvent.click(optionButton(block, "Zones"));
    await userEvent.click(optionButton(block, "Format"));
    await userEvent.click(optionButton(block, "Parse"));
    await userEvent.click(optionButton(block, "Format"));
    expect(mock.state.sentMessages).toHaveLength(0);
    expect(sendButton).toBeEnabled();
    if (sendButton !== null) await userEvent.click(sendButton);
    await waitFor(() => expect(mock.state.sentMessages).toHaveLength(1));
    expect(mock.state.sentMessages[0]?.text).toBe(
      `"${LIBRARY.question}"="date-fns (Recommended)"\n"${FEATURES.question}"="Parse, Zones"`,
    );
  });

  it("shows the chosen labels once the answer message follows, with no buttons", async () => {
    openThread([
      userEntry(1, "Plan the dates work."),
      ...structuredEntries(2, "c1", [LIBRARY, FEATURES]),
      userEntry(4, `"${LIBRARY.question}"="dayjs"\n"${FEATURES.question}"="Format, Zones"`),
    ]);
    const block = await cardOf(LIBRARY.question);
    expect(block).toHaveTextContent("dayjs");
    expect(block).toHaveTextContent("Format, Zones");
    expect(block).not.toHaveTextContent("Answered in chat");
    expect(within(block).queryAllByRole("button")).toHaveLength(0);
  });

  it("shows Answered in chat when the user typed their own answer", async () => {
    openThread([
      userEntry(1, "Pick a library."),
      ...structuredEntries(2, "c1", [LIBRARY]),
      userEntry(4, "Neither, use Temporal."),
    ]);
    const block = await cardOf(LIBRARY.question);
    expect(block).toHaveTextContent("Answered in chat");
    expect(within(block).queryAllByRole("button")).toHaveLength(0);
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
