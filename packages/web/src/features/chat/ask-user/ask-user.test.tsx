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
import { afterEach, beforeEach, describe, expect, it } from "vitest";

let server: SetupServer | undefined;
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});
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

const RUNTIME = {
  question: "Which runtime should it run on?",
  header: "Runtime",
  options: [option("Node"), option("Bun")],
};
const THREE = [LIBRARY, FEATURES, RUNTIME];

/**
 * The button inside `block` whose label (its aria-label, else its text) matches `name`. Virtuoso
 * hides its rows from the accessibility tree, so role and name queries cannot see them.
 */
function findButton(block: HTMLElement, name: string | RegExp): HTMLElement | undefined {
  return [...block.querySelectorAll<HTMLElement>("button")].find((button) => {
    const label = button.getAttribute("aria-label") ?? button.textContent.trim();
    return typeof name === "string" ? label === name : name.test(label);
  });
}

function buttonNamed(block: HTMLElement, name: string | RegExp): HTMLElement {
  const button = findButton(block, name);
  if (button === undefined) throw new Error(`no button named ${String(name)}`);
  return button;
}

/** A three-question card, open, in the default steps view. */
async function openThreeQuestions() {
  const app = openThread([
    userEntry(1, "Plan the dates work."),
    ...structuredEntries(2, "c1", THREE),
  ]);
  return { ...app, block: await cardOf(LIBRARY.question) };
}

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
  });

  it("gives one question no counter, chips, toggle or Previous and Next", async () => {
    openThread([userEntry(1, "Pick a library."), ...structuredEntries(2, "c1", [LIBRARY])]);
    const block = await cardOf(LIBRARY.question);
    expect(buttonNamed(block, "Send answers")).toBeDisabled();
    expect(block).not.toHaveTextContent("1 of 1");
    for (const name of ["Next", "Previous", "Show as list", "Show one at a time"]) {
      expect(findButton(block, name)).toBeUndefined();
    }
    expect(block.querySelector("nav")).toBeNull();
  });

  it("moves focus to the composer from Type my own answer", async () => {
    openThread([userEntry(1, "Pick a library."), ...structuredEntries(2, "c1", [LIBRARY])]);
    const block = await cardOf(LIBRARY.question);
    await userEvent.click(within(block).getByText("Type my own answer"));
    expect(document.activeElement).toBe(await screen.findByLabelText("Message text"));
  });

  it("does not send a single single-select question on tap: Send answers sends it", async () => {
    const { mock } = openThread([
      userEntry(1, "Pick a library."),
      ...structuredEntries(2, "c1", [LIBRARY]),
    ]);
    const block = await cardOf(LIBRARY.question);
    await userEvent.click(optionButton(block, "dayjs"));
    expect(mock.state.sentMessages).toHaveLength(0);
    await userEvent.click(buttonNamed(block, "Send answers"));
    await waitFor(() => expect(mock.state.sentMessages).toHaveLength(1));
    expect(mock.state.sentMessages[0]).toMatchObject({
      threadId: THREAD,
      text: `"${LIBRARY.question}"="dayjs"`,
    });
  });

  it("sends a note with the answer in the CLI format", async () => {
    const { mock } = openThread([
      userEntry(1, "Pick a library."),
      ...structuredEntries(2, "c1", [LIBRARY]),
    ]);
    const block = await cardOf(LIBRARY.question);
    await userEvent.click(optionButton(block, "dayjs"));
    await userEvent.click(within(block).getByText("Add a note"));
    await userEvent.type(within(block).getByLabelText("Note for the agent"), "small{Enter}bundle");
    await userEvent.click(buttonNamed(block, "Send answers"));
    await waitFor(() => expect(mock.state.sentMessages).toHaveLength(1));
    expect(mock.state.sentMessages[0]?.text).toBe(
      `"${LIBRARY.question}"="dayjs". user notes: small bundle.`,
    );
  });

  it('sends "(no option)" for a question with only a note', async () => {
    const { mock } = openThread([
      userEntry(1, "Pick a library."),
      ...structuredEntries(2, "c1", [LIBRARY]),
    ]);
    const block = await cardOf(LIBRARY.question);
    const send = buttonNamed(block, "Send answers");
    expect(send).toBeDisabled();
    await userEvent.click(within(block).getByText("Add a note"));
    await userEvent.type(within(block).getByLabelText("Note for the agent"), "Neither");
    expect(send).toBeEnabled();
    await userEvent.click(send);
    await waitFor(() => expect(mock.state.sentMessages).toHaveLength(1));
    expect(mock.state.sentMessages[0]?.text).toBe(
      `"${LIBRARY.question}"="(no option)". user notes: Neither.`,
    );
  });

  it("shows a question at a time, with a counter, and steps with Next and Previous", async () => {
    const { block } = await openThreeQuestions();
    expect(block).toHaveTextContent("1 of 3");
    expect(within(block).queryByText(FEATURES.question)).toBeNull();
    expect(buttonNamed(block, "Previous")).toBeDisabled();
    expect(within(block).queryByText("Send answers")).toBeNull();
    await userEvent.click(buttonNamed(block, "Next"));
    expect(block).toHaveTextContent("2 of 3");
    expect(within(block).getByText(FEATURES.question)).toBeInTheDocument();
    expect(within(block).queryByText(LIBRARY.question)).toBeNull();
    // Focus follows to the question.
    expect(document.activeElement).toBe(within(block).getByText(FEATURES.question));
    await userEvent.click(buttonNamed(block, "Previous"));
    expect(block).toHaveTextContent("1 of 3");
    expect(document.activeElement).toBe(within(block).getByText(LIBRARY.question));
  });

  it("jumps to a question from its chip and marks answered questions", async () => {
    const { block } = await openThreeQuestions();
    await userEvent.click(buttonNamed(block, /^Runtime/));
    expect(block).toHaveTextContent("3 of 3");
    expect(within(block).getByText(RUNTIME.question)).toBeInTheDocument();
    // The last step ends in Send answers, not Next.
    expect(buttonNamed(block, "Send answers")).toBeDisabled();
    expect(findButton(block, "Next")).toBeUndefined();
    await userEvent.click(optionButton(block, "Bun"));
    expect(buttonNamed(block, /^Runtime\s*\(answered\)/)).toBeInTheDocument();
    expect(buttonNamed(block, /^Library$/)).toBeInTheDocument();
  });

  it("moves on after a single-select tap, except on the last question or in multi-select", async () => {
    const { block, mock } = await openThreeQuestions();
    await userEvent.click(optionButton(block, "dayjs"));
    await waitFor(() => expect(block).toHaveTextContent("2 of 3"));
    // Multi-select stays put.
    await userEvent.click(optionButton(block, "Parse"));
    await userEvent.click(optionButton(block, "Format"));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(block).toHaveTextContent("2 of 3");
    await userEvent.click(buttonNamed(block, "Next"));
    expect(block).toHaveTextContent("3 of 3");
    await userEvent.click(optionButton(block, "Node"));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(block).toHaveTextContent("3 of 3");
    expect(mock.state.sentMessages).toHaveLength(0);
    await userEvent.click(buttonNamed(block, "Send answers"));
    await waitFor(() => expect(mock.state.sentMessages).toHaveLength(1));
    expect(mock.state.sentMessages[0]?.text).toBe(
      [
        `"${LIBRARY.question}"="dayjs"`,
        `"${FEATURES.question}"="Parse, Format"`,
        `"${RUNTIME.question}"="Node"`,
      ].join("\n"),
    );
  });

  it("lists the questions the user left blank on an unanswered line", async () => {
    const { block, mock } = await openThreeQuestions();
    await userEvent.click(buttonNamed(block, /^Features/));
    await userEvent.click(optionButton(block, "Zones"));
    await userEvent.click(buttonNamed(block, /^Runtime/));
    await userEvent.click(buttonNamed(block, "Send answers"));
    await waitFor(() => expect(mock.state.sentMessages).toHaveLength(1));
    expect(mock.state.sentMessages[0]?.text).toBe(
      `"${FEATURES.question}"="Zones"\nunanswered: "${LIBRARY.question}", "${RUNTIME.question}".`,
    );
  });

  it("switches to a list with every question, and remembers it in a new card", async () => {
    const { block, unmount, server: first } = await openThreeQuestions();
    await userEvent.click(buttonNamed(block, "Show as list"));
    expect(localStorage.getItem("canopy.askUser.view")).toBe("list");
    for (const each of THREE) expect(within(block).getByText(each.question)).toBeInTheDocument();
    expect(block).not.toHaveTextContent("1 of 3");
    expect(findButton(block, "Next")).toBeUndefined();
    expect(buttonNamed(block, "Send answers")).toBeDisabled();
    unmount();
    first.close();
    openThread([userEntry(1, "Plan the dates work."), ...structuredEntries(2, "c1", THREE)]);
    const again = await cardOf(LIBRARY.question);
    expect(within(again).getByText(RUNTIME.question)).toBeInTheDocument();
    await userEvent.click(buttonNamed(again, "Show one at a time"));
    expect(again).toHaveTextContent("1 of 3");
    expect(localStorage.getItem("canopy.askUser.view")).toBe("steps");
  });

  it("restores selections, notes and the step from sessionStorage, and clears it once sent", async () => {
    const { block, unmount, server: first } = await openThreeQuestions();
    await userEvent.click(optionButton(block, "dayjs"));
    await waitFor(() => expect(block).toHaveTextContent("2 of 3"));
    await userEvent.click(within(block).getByText("Add a note"));
    await userEvent.type(within(block).getByLabelText("Note for the agent"), "Keep it small");
    unmount();
    first.close();
    const { mock } = openThread([
      userEntry(1, "Plan the dates work."),
      ...structuredEntries(2, "c1", THREE),
    ]);
    const again = await cardOf(FEATURES.question);
    expect(again).toHaveTextContent("2 of 3");
    expect(within(again).getByText("Keep it small")).toBeInTheDocument();
    await userEvent.click(buttonNamed(again, "Previous"));
    expect(optionButton(again, "dayjs")).toHaveAttribute("data-state", "on");
    await userEvent.click(buttonNamed(again, /^Runtime/));
    await userEvent.click(buttonNamed(again, "Send answers"));
    await waitFor(() => expect(mock.state.sentMessages).toHaveLength(1));
    expect(mock.state.sentMessages[0]?.text).toContain(`"${FEATURES.question}"="(no option)"`);
    await waitFor(() => expect(sessionStorage.length).toBe(0));
  });

  it("sends the list view's answers with its own Send answers", async () => {
    localStorage.setItem("canopy.askUser.view", "list");
    const { block, mock } = await openThreeQuestions();
    await userEvent.click(optionButton(block, "dayjs"));
    await userEvent.click(optionButton(block, "Bun"));
    // A single-select tap does not move on in a list.
    expect(within(block).getByText(RUNTIME.question)).toBeInTheDocument();
    await userEvent.click(buttonNamed(block, "Send answers"));
    await waitFor(() => expect(mock.state.sentMessages).toHaveLength(1));
    expect(mock.state.sentMessages[0]?.text).toBe(
      `"${LIBRARY.question}"="dayjs"\n"${RUNTIME.question}"="Bun"\nunanswered: "${FEATURES.question}".`,
    );
  });

  it("shows the chosen labels, notes and unanswered questions once the answer follows", async () => {
    openThread([
      userEntry(1, "Plan the dates work."),
      ...structuredEntries(2, "c1", THREE),
      userEntry(
        4,
        `"${LIBRARY.question}"="dayjs". user notes: Small bundle.\n"${FEATURES.question}"="Format, Zones"\nunanswered: "${RUNTIME.question}".`,
      ),
    ]);
    const block = await cardOf(LIBRARY.question);
    expect(block).toHaveTextContent("dayjs");
    expect(block).toHaveTextContent("Small bundle");
    expect(block).toHaveTextContent("Format, Zones");
    expect(block).toHaveTextContent("Unanswered");
    expect(block).not.toHaveTextContent("Answered in chat");
    expect(block.querySelectorAll("button")).toHaveLength(0);
  });

  it("still reads an answer message from before notes existed", async () => {
    openThread([
      userEntry(1, "Plan the dates work."),
      ...structuredEntries(2, "c1", [LIBRARY, FEATURES]),
      userEntry(4, `"${LIBRARY.question}"="dayjs"\n"${FEATURES.question}"="Format, Zones"`),
    ]);
    const block = await cardOf(LIBRARY.question);
    expect(block).toHaveTextContent("dayjs");
    expect(block).toHaveTextContent("Format, Zones");
    expect(block).not.toHaveTextContent("Answered in chat");
  });

  it("shows Answered in chat when the user typed their own answer", async () => {
    openThread([
      userEntry(1, "Pick a library."),
      ...structuredEntries(2, "c1", [LIBRARY]),
      userEntry(4, "Neither, use Temporal."),
    ]);
    const block = await cardOf(LIBRARY.question);
    expect(block).toHaveTextContent("Answered in chat");
    expect(block.querySelectorAll("button")).toHaveLength(0);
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
