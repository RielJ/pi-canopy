/**
 * The scripted model's part in the browser journey `scroll`: a session long enough to scroll, and a
 * reply that grows for about a minute while the reader scrolls.
 */
import type { ScriptStep } from "./scripted-provider";

const HISTORY_STEPS = 24;
const STREAMED_LINES = 400;

/** Paragraphs of different lengths, so rows differ from the height the list guesses for them. */
const part = (n: number): string =>
  [
    `## Part ${n}`,
    ...Array.from({ length: 1 + (n % 4) }, (_, i) =>
      `Part ${n}, paragraph ${i + 1}. `.concat("The reader scrolls past this text. ".repeat(4 + n)),
    ),
    ...(n % 3 === 0 ? ["```ts\nconst one = 1;\nconst two = 2;\nconst three = 3;\n```"] : []),
  ].join("\n\n");

export const SCROLL_SCENARIOS: Readonly<Record<string, readonly ScriptStep[]>> = {
  "scroll: long history": [
    ...Array.from({ length: HISTORY_STEPS }, (_, i): ScriptStep => ({
      kind: "tools",
      text: part(i + 1),
      calls: [{ name: "probe", arguments: {}, id: `call_scroll_${i}` }],
    })),
    { kind: "text", text: "The long history ends here." },
  ],
  "scroll: slow reply": [
    {
      kind: "text",
      text: Array.from({ length: STREAMED_LINES }, (_, i) => `- line ${i + 1}`).join("\n"),
      chunkDelayMs: 100,
    },
  ],
};
