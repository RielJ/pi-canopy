/** A tree's title: the first message's first line at once, the small model's own title later. */

/** The most characters (code points) a title made here keeps. */
const TITLE_MAX = 80;
/** The most characters (code points) of the message the title request sends. */
const REQUEST_TEXT_MAX = 2_000;

const cut = (text: string, max: number): string => Array.from(text).slice(0, max).join("").trim();

export const TITLE_SYSTEM_PROMPT = [
  "You name chat threads.",
  "Reply with a title of 3 to 7 words for the user's message, in the language of the message.",
  "Reply with the title only: plain text, no quotes, no trailing period, no markdown.",
].join(" ");

export const titleRequestText = (message: string): string => cut(message.trim(), REQUEST_TEXT_MAX);

/** A `/skill:name` reference: it steers the agent and is not part of the name. */
const SKILL_REF = /(?<![^\s(])\/skill:[A-Za-z0-9][\w-]*/g;

/** The message's first line without `/skill:` references; the line as is when nothing else is on it. */
export function firstLineTitle(message: string): string {
  const line = message.trim().split(/\r?\n/, 1)[0] ?? "";
  const named = line
    .replace(SKILL_REF, "")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
  return cut(named === "" ? line : named, TITLE_MAX);
}

const QUOTES = /^["'`“”‘’«»„]+|["'`“”‘’«»„]+$/gu;

/**
 * A model reply as a title: its first non-empty line without wrapping quotes or a trailing period.
 * Undefined when nothing is left.
 */
export function cleanTitle(reply: string): string | undefined {
  const line = reply
    .split(/\r?\n/)
    .map((part) => part.trim())
    .find((part) => part !== "");
  if (line === undefined) return undefined;
  const title = cut(line.replace(QUOTES, "").trim().replace(/\.+$/u, ""), TITLE_MAX);
  return title === "" ? undefined : title;
}
