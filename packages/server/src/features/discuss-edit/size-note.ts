/**
 * Tree-roles FR-DE8: when a Discuss node's unlanded edits first pass 5 files or 200 changed lines,
 * the tool result that crossed gets a note suggesting a Build node. The note never blocks.
 *
 * The size is the edit worktree (committed and not) against the merge-base with the landing
 * target, so landed edits drop out and the next run starts under the limit again. The note fires
 * on the crossing from under to over, which happens at most once per run. The last measurement is
 * kept in memory: after a server restart, a node already over the limit gets the note once more.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Context } from "@earendil-works/chord/context";
import { runGit } from "@/features/build/git";

export const SIZE_NOTE =
  "This is growing past a small fix. Consider proposing a Build node for the rest.";

export const SIZE_LIMITS = { files: 5, lines: 200 } as const;

export type EditSize = { readonly files: number; readonly lines: number };

/** Pure: files and added plus deleted lines in `git diff --numstat` output. Binary files count 0 lines. */
export function sizeFromNumstat(numstat: string): EditSize {
  let files = 0;
  let lines = 0;
  for (const row of numstat.split("\n")) {
    const [added, deleted] = row.split("\t");
    if (added === undefined || deleted === undefined) continue;
    files += 1;
    lines += (Number.parseInt(added, 10) || 0) + (Number.parseInt(deleted, 10) || 0);
  }
  return { files, lines };
}

export function overLimit(size: EditSize): boolean {
  return size.files > SIZE_LIMITS.files || size.lines > SIZE_LIMITS.lines;
}

function countLines(text: string): number {
  if (text === "") return 0;
  const breaks = text.split("\n").length - 1;
  return text.endsWith("\n") ? breaks : breaks + 1;
}

/** The size of the edits in `worktree` that have not landed on `target`. */
export async function measureEdits(input: {
  readonly worktree: string;
  readonly target: string;
  readonly context: Context;
}): Promise<EditSize | undefined> {
  const { worktree, context } = input;
  const base = await runGit({ cwd: worktree, args: ["merge-base", "HEAD", input.target], context });
  const from = base.kind === "ok" ? base.stdout.trim() : "HEAD";
  const diff = await runGit({ cwd: worktree, args: ["diff", "--numstat", from], context });
  if (diff.kind !== "ok") return undefined;
  const tracked = sizeFromNumstat(diff.stdout);
  const others = await runGit({
    cwd: worktree,
    args: ["ls-files", "--others", "--exclude-standard", "-z"],
    context,
  });
  if (others.kind !== "ok") return tracked;
  const paths = others.stdout.split("\0").filter((path) => path !== "");
  let { files, lines } = tracked;
  for (const path of paths) {
    files += 1;
    if (overLimit({ files, lines })) break;
    const text = await readFile(join(worktree, path), "utf8").catch(() => "");
    lines += countLines(text);
  }
  return { files, lines };
}

export type SizeNotes = {
  /** Whether this measurement crossed the limit since the node's last one. */
  crossed(threadId: string, size: EditSize): boolean;
};

export function createSizeNotes(): SizeNotes {
  const over = new Map<string, boolean>();
  return {
    crossed(threadId, size) {
      const now = overLimit(size);
      const before = over.get(threadId) === true;
      over.set(threadId, now);
      return now && !before;
    },
  };
}
