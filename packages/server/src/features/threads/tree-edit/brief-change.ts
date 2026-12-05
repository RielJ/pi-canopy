import { diffLines } from "diff";

/** Upper bound on the change summary a brief update sends; the full brief is in `canopy_context`. */
export const BRIEF_CHANGE_MAX_CHARS = 400;

/** How a brief update message starts; compaction finds the latest one by it. */
export const BRIEF_UPDATE_PREFIX = "[Brief updated by ";

/**
 * Node context rec #1: the message `update_node` sends a started node when its brief changes. The
 * brief lives only in `canopy_context`, so the message points there and summarizes the change as
 * a line diff (`-` removed, `+` added), capped at {@link BRIEF_CHANGE_MAX_CHARS}.
 */
export function briefUpdateMessage({
  editor,
  before,
  after,
}: {
  editor: string;
  before: string | null;
  after: string;
}): string {
  const head = `${BRIEF_UPDATE_PREFIX}"${editor}"] Your brief in canopy_context changed; re-read it there before you continue.`;
  const changes = briefChange(before ?? "", after);
  return changes === "" ? head : `${head}\nWhat changed:\n${changes}`;
}

/** The changed lines of `before` → `after`, blank lines dropped, cut at the cap with a marker. */
export function briefChange(before: string, after: string): string {
  const lines: string[] = [];
  for (const part of diffLines(before, after)) {
    if (part.added !== true && part.removed !== true) continue;
    const mark = part.added === true ? "+" : "-";
    for (const line of part.value.split("\n")) {
      if (line.trim() !== "") lines.push(`${mark} ${line}`);
    }
  }
  const text = lines.join("\n");
  if (text.length <= BRIEF_CHANGE_MAX_CHARS) return text;
  return `${text.slice(0, BRIEF_CHANGE_MAX_CHARS - 1)}…`;
}
