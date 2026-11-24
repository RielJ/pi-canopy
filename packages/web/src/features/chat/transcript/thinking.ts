/** FR-30a: a thinking block's collapsed row reads its title and how long the response took. */

const HEADING = /^#{1,6}\s+(.+?)\s*#*$/;
const BOLD_LINE = /^(?:\*\*|__)(.+?)(?:\*\*|__)[:.]?$/;

/** The first bold line or heading of the thinking text, else "Thinking". */
export function thinkingTitle(text: string): string {
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    const match = HEADING.exec(line) ?? BOLD_LINE.exec(line);
    const title = match?.[1]?.trim();
    if (title !== undefined && title !== "") return title;
  }
  return "Thinking";
}

/** A short duration: "<1s", "12s", "1m 5s". */
export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 1) return "<1s";
  if (seconds < 60) return `${seconds}s`;
  const rest = seconds % 60;
  return rest === 0 ? `${Math.floor(seconds / 60)}m` : `${Math.floor(seconds / 60)}m ${rest}s`;
}
