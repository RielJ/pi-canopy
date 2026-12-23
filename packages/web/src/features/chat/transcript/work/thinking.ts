/** FR-30a: a thinking block's collapsed row reads its title and how long the response took. */

const HEADING = /^#{1,6}\s+(.+?)\s*#*$/;
const BOLD_LINE = /^(?:\*\*|__)(.+?)(?:\*\*|__)[:.]?$/;

/**
 * A thinking block split for its row: the title is the first bold line or heading ("Thinking" when
 * there is none), and the body is the text without that line, so the expanded row doesn't repeat
 * its title.
 */
export function thinkingParts(text: string): { title: string; body: string } {
  const lines = text.split("\n");
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    const match = HEADING.exec(line) ?? BOLD_LINE.exec(line);
    const title = match?.[1]?.trim();
    if (title !== undefined && title !== "") {
      const body = lines.toSpliced(index, 1).join("\n").trim();
      return { title, body };
    }
  }
  return { title: "Thinking", body: text.trim() };
}

/** The first bold line or heading of the thinking text, else "Thinking". */
export function thinkingTitle(text: string): string {
  return thinkingParts(text).title;
}

/** A short duration: "<1s", "12s", "1m 5s". */
export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 1) return "<1s";
  if (seconds < 60) return `${seconds}s`;
  const rest = seconds % 60;
  return rest === 0 ? `${Math.floor(seconds / 60)}m` : `${Math.floor(seconds / 60)}m ${rest}s`;
}
