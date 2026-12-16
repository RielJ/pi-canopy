// @ts-nocheck CP3a-2d: convert to contract rows
import {
  assistantEntry,
  assistantMessage,
  threadView,
  toolResultEntry,
  userEntry,
} from "./thread-fixtures";

const QUESTIONS = [
  {
    question: "Which date library should the scheduler use?",
    header: "Library",
    options: [
      {
        label: "date-fns (Recommended)",
        description: "Tree-shakes to the functions we call; already used by the billing service.",
      },
      { label: "dayjs", description: "Smallest bundle, but time zones need a plugin." },
      {
        label: "Temporal polyfill",
        description: "The future standard API, at about 20 kB more until browsers ship it.",
      },
    ],
    multiSelect: false,
  },
  {
    question: "Which parts should the first pull request cover?",
    header: "Scope",
    options: [
      { label: "Parsing", description: "Read the dates users type in the booking form." },
      { label: "Formatting", description: "Show dates in each user's locale." },
      { label: "Time zones", description: "Convert between the venue's zone and the user's." },
    ],
    multiSelect: true,
  },
  {
    question: "How should the scheduler store times?",
    header: "Storage",
    options: [
      { label: "UTC instants", description: "One timestamp per booking, converted on display." },
      {
        label: "Local time and zone",
        description: "Keeps what the user typed; needs the venue's zone name.",
      },
    ],
    multiSelect: false,
  },
];

/**
 * Dev mock (`?ask-user` on any page): `root-docs` becomes a chat whose agent asks three questions
 * (single-select, multi-select, single-select) with answer options through `ask_user_question`, to judge the card at 390 px and on desktop.
 */
export function askUserTranscripts(): Record<string, unknown> {
  return {
    "root-docs": threadView({
      entries: [
        userEntry(1, "Add date handling to the booking scheduler."),
        assistantEntry(
          2,
          assistantMessage({
            content: [
              { type: "text", text: "Two decisions before I start." },
              {
                type: "toolCall",
                id: "ask-dates",
                name: "ask_user_question",
                arguments: { questions: QUESTIONS },
              },
            ],
            stopReason: "toolUse",
          }),
        ),
        toolResultEntry(3, {
          toolCallId: "ask-dates",
          toolName: "ask_user_question",
          text: "The user sees your question. Stop here and do not answer it yourself.",
          details: { questions: QUESTIONS },
        }),
      ],
    }),
  };
}
