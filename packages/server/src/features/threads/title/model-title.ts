/**
 * Model-written thread titles. A new root without a title, and each new Improve driver, starts
 * with its message's first line (`firstLineTitle`) as a placeholder. In the background, the
 * thread's effective model writes a short title, which replaces the placeholder through the
 * thread-update path only while the placeholder still stands, so a user rename wins.
 */
import type { Models } from "@earendil-works/pi-ai";
import type { ModelRef } from "@pi-canopy/shared/threads/run-settings";

/** The most message characters (code points) the title request sends. */
export const TITLE_TEXT_MAX = 2_000;
/** The most characters (code points) a model-written title keeps. */
export const MODEL_TITLE_MAX = 80;

const TITLE_MAX_TOKENS = 64;

export const TITLE_SYSTEM_PROMPT = [
  "You name chat threads.",
  "Reply with a title of 3 to 7 words for the user's message, in the language of the message.",
  "Reply with the title only: plain text, no quotes, no trailing period, no markdown.",
].join(" ");

/**
 * Writes a title for `text` with `model`, and returns the model's raw reply. Rejects on a model
 * error. Injectable, so tests stub it instead of calling a model.
 */
export type GenerateTitle = (input: {
  readonly model: ModelRef;
  readonly text: string;
}) => Promise<string>;

/** `text` cut to {@link TITLE_TEXT_MAX} code points. */
export function titleRequestText(text: string): string {
  const points = Array.from(text.trim());
  return points.length <= TITLE_TEXT_MAX
    ? points.join("")
    : points.slice(0, TITLE_TEXT_MAX).join("");
}

const QUOTES = /^["'`“”‘’«»„]+|["'`“”‘’«»„]+$/gu;

/**
 * A model reply as a title: the first non-empty line, trimmed, without wrapping quotes or a
 * trailing period, cut to {@link MODEL_TITLE_MAX} code points. Undefined when nothing is left.
 */
export function cleanTitle(reply: string): string | undefined {
  const line = reply
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part !== "");
  if (line === undefined) return undefined;
  const bare = line.replace(QUOTES, "").trim().replace(/\.+$/u, "").trim();
  const cut = Array.from(bare).slice(0, MODEL_TITLE_MAX).join("").trim();
  return cut === "" ? undefined : cut;
}

/**
 * One `completeSimple` call on `ref` with `systemPrompt` and `text` (cut by
 * {@link titleRequestText}); resolves with the reply's text. Rejects on a model error.
 */
export async function completeText(
  models: Pick<Models, "getModel" | "completeSimple">,
  input: {
    readonly model: ModelRef;
    readonly systemPrompt: string;
    readonly text: string;
    readonly maxTokens: number;
  },
): Promise<string> {
  const ref = input.model;
  const model = models.getModel(ref.provider, ref.id);
  if (model === undefined) throw new Error(`no model ${ref.provider}/${ref.id}`);
  const reply = await models.completeSimple(
    model,
    {
      systemPrompt: input.systemPrompt,
      messages: [{ role: "user", content: titleRequestText(input.text), timestamp: Date.now() }],
    },
    { maxTokens: input.maxTokens },
  );
  if (reply.stopReason === "error" || reply.stopReason === "aborted") {
    throw new Error(reply.errorMessage ?? `model request ${reply.stopReason}`);
  }
  return reply.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
}

/** The production {@link GenerateTitle}: one `completeSimple` call on the thread's model. */
export function createModelTitleGenerator(
  models: Pick<Models, "getModel" | "completeSimple">,
): GenerateTitle {
  return ({ model, text }) =>
    completeText(models, {
      model,
      systemPrompt: TITLE_SYSTEM_PROMPT,
      text,
      maxTokens: TITLE_MAX_TOKENS,
    });
}
