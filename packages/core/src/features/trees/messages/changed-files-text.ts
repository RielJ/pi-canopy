/**
 * The block that tells a node which files changed since it read them (pi-kit NO-3), and the reader
 * that turns it back into a transcript row (NO-4). Both live here so they cannot drift apart.
 */
import type { ChangedFilesRow } from "@pi-canopy/shared/transcript/transcript-rows";
import { MARK, type NodeRef, nodeName } from "./node-texts";

/** Files one block names; the rest are counted. */
const MAX_LISTED = 20;

const BLOCK = /(?:^|\n\n)<canopy-notice>\n([\s\S]*?)\n<\/canopy-notice>(?=\n\n|$)/;
const LINE = new RegExp(
  String.raw`^(.+) changed since you read it(?: \(landed by ${MARK}"(.*)" \((\S+)\)\))?` +
    String.raw`\. Re-read it before relying on it\.$`,
);

export type ChangedFile = { readonly path: string; readonly landedBy?: NodeRef };

export function changedFilesText(files: readonly ChangedFile[]): string {
  const lines = files.slice(0, MAX_LISTED).map(({ path, landedBy }) => {
    const by = landedBy === undefined ? "" : ` (landed by ${nodeName(landedBy)})`;
    return `${path} changed since you read it${by}. Re-read it before relying on it.`;
  });
  const more = files.length - MAX_LISTED;
  if (more > 0) lines.push(`${more} more files you read changed too.`);
  return ["<canopy-notice>", ...lines, "</canopy-notice>"].join("\n");
}

/** The files a note names, and the rest of the note. */
export function readChangedFiles(note: string): {
  readonly files: ChangedFilesRow["files"];
  readonly rest: string;
} {
  const block = BLOCK.exec(note);
  const files = (block?.[1] ?? "").split("\n").flatMap((line) => {
    const [, path, title, threadId] = LINE.exec(line) ?? [];
    if (path === undefined) return [];
    const by = threadId === undefined ? {} : { landedBy: { threadId, title: title || undefined } };
    return [{ path, ...by }];
  });
  return files.length === 0
    ? { files, rest: note }
    : { files, rest: note.replace(BLOCK, "").trim() };
}
