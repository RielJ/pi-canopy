import { Button } from "@/components/ui/button";
import { CodeTokens } from "@/features/files/code-tokens";
import { languageForPath } from "@/features/files/file-language";
import { useHighlighted } from "@/features/files/use-highlighted";
import { cn } from "@/lib/utils";
import type { DiffHunk, FileChange } from "@pi-canopy/shared/changes/changes";
import { useMemo, useState } from "react";
import type { HighlightToken } from "streamdown";
import {
  countLines,
  hunkHeader,
  numberedLines,
  splitPath,
  splitRows,
  type NumberedLine,
} from "./changes-model";
import { ChangeLetter, Counts } from "./file-list";

/** Rows drawn before "Show all": a new file of thousands of lines would block the page. */
const ROWS_SHOWN = 1_000;

const TINT = {
  context: "",
  add: "bg-emerald-500/10",
  remove: "bg-red-500/10",
} as const satisfies Record<NumberedLine["kind"], string>;

const SIGN = { context: " ", add: "+", remove: "−" } as const satisfies Record<
  NumberedLine["kind"],
  string
>;

const NUMBER = "shrink-0 pr-2 text-right text-muted-foreground/70 select-none";

/** One side of the hunk as code: the lines before the change, or after it. */
function codeOf(hunk: DiffHunk, side: "add" | "remove"): string {
  return hunk.lines
    .filter(({ kind }) => kind === "context" || kind === side)
    .map(({ text }) => text)
    .join("\n");
}

/** Each side of the hunk highlighted on its own, since each is the code of one file version. */
function useSides(hunk: DiffHunk, path: string) {
  const language = languageForPath(path);
  const old = useMemo(() => codeOf(hunk, "remove"), [hunk]);
  const next = useMemo(() => codeOf(hunk, "add"), [hunk]);
  return {
    old: useHighlighted(old, language).tokens,
    next: useHighlighted(next, language).tokens,
  };
}

type Sides = ReturnType<typeof useSides>;

function tokensOf(line: NumberedLine, hunk: DiffHunk, sides: Sides): readonly HighlightToken[] {
  const tokens =
    line.kind === "remove"
      ? sides.old[line.oldLine - hunk.oldStart]
      : sides.next[line.newLine - hunk.newStart];
  return tokens ?? [];
}

function Code({ line, tokens }: { line: NumberedLine; tokens: readonly HighlightToken[] }) {
  return (
    <span className="min-w-0 flex-1 pr-2 break-words whitespace-pre-wrap">
      {tokens.length === 0 ? line.text === "" ? "\n" : line.text : <CodeTokens tokens={tokens} />}
    </span>
  );
}

function Sign({ kind }: { kind: NumberedLine["kind"] }) {
  return (
    <span
      className={cn(
        "w-4 shrink-0 select-none",
        kind === "add" && "text-emerald-700 dark:text-emerald-400",
        kind === "remove" && "text-red-700 dark:text-red-400",
      )}
    >
      {SIGN[kind]}
    </span>
  );
}

function SplitCell({
  line,
  number,
  tokens,
  gutter,
}: {
  line: NumberedLine | null;
  number: number | undefined;
  tokens: readonly HighlightToken[];
  gutter: string;
}) {
  if (line === null) return <div className="bg-muted/40" />;
  return (
    <div data-kind={line.kind} className={cn("flex min-w-0 pl-2", TINT[line.kind])}>
      <span aria-hidden className={NUMBER} style={{ width: gutter, boxSizing: "content-box" }}>
        {number}
      </span>
      <Sign kind={line.kind} />
      <Code line={line} tokens={tokens} />
    </div>
  );
}

/** Room for the file's longest line number, so the code of every hunk starts at one column. */
function gutterOf(hunks: readonly DiffHunk[]): string {
  const lastLines = hunks.map(
    ({ oldStart, newStart, lines }) => Math.max(oldStart, newStart) + lines.length,
  );
  return `${String(Math.max(0, ...lastLines)).length}ch`;
}

function Hunk({
  hunk,
  path,
  isSplit,
  gutter,
}: {
  hunk: DiffHunk;
  path: string;
  isSplit: boolean;
  gutter: string;
}) {
  const sides = useSides(hunk, path);
  const lines = useMemo(() => numberedLines(hunk), [hunk]);
  const rows = useMemo(() => (isSplit ? splitRows(lines) : []), [isSplit, lines]);
  const [showsAll, setShowsAll] = useState(false);
  const total = isSplit ? rows.length : lines.length;
  const limit = showsAll ? total : ROWS_SHOWN;
  return (
    <>
      <p className="flex flex-wrap gap-x-3 bg-muted/60 px-3 py-1 text-muted-foreground">
        <span className="select-none">{hunkHeader(hunk)}</span>
        <span>
          Turn {hunk.turn}
          {hunk.commit === null ? null : ` · ${hunk.commit.slice(0, 7)}`}
        </span>
      </p>
      {isSplit
        ? rows.slice(0, limit).map((row, index) => (
            <div key={index} data-testid="diff-row" className="grid grid-cols-2">
              <SplitCell
                line={row.old}
                number={row.old?.oldLine}
                tokens={row.old === null ? [] : (sides.old[row.old.oldLine - hunk.oldStart] ?? [])}
                gutter={gutter}
              />
              <div className="flex min-w-0 flex-col border-l *:flex-1">
                <SplitCell
                  line={row.new}
                  number={row.new?.newLine}
                  tokens={row.new === null ? [] : tokensOf(row.new, hunk, sides)}
                  gutter={gutter}
                />
              </div>
            </div>
          ))
        : lines.slice(0, limit).map((line, index) => (
            <div
              key={index}
              data-testid="diff-row"
              data-kind={line.kind}
              className={cn("flex pl-2", TINT[line.kind])}
            >
              <span
                aria-hidden
                className={NUMBER}
                style={{ width: gutter, boxSizing: "content-box" }}
              >
                {line.kind === "remove" ? line.oldLine : line.newLine}
              </span>
              <Sign kind={line.kind} />
              <Code line={line} tokens={tokensOf(line, hunk, sides)} />
            </div>
          ))}
      {total <= limit ? null : (
        <div className="border-t p-2 text-center font-sans">
          <Button type="button" size="sm" variant="outline" onClick={() => setShowsAll(true)}>
            Show all {total.toLocaleString()} lines
          </Button>
        </div>
      )}
    </>
  );
}

/** One file's changes: side by side where there is room, one column on a phone. */
export function FileDiff({ file, isSplit }: { file: FileChange; isSplit: boolean }) {
  const { folder, name } = splitPath(file.path);
  const gutter = gutterOf(file.hunks);
  return (
    <article aria-label={file.path} className="overflow-clip rounded-lg border">
      <header className="sticky top-0 z-10 flex items-center gap-2 border-b bg-card px-3 py-2">
        <ChangeLetter change={file.change} />
        <h2 title={file.path} className="flex min-w-0 flex-1 font-mono text-small">
          {folder === "" ? null : (
            <span className="truncate text-muted-foreground max-lg:hidden">{folder}/</span>
          )}
          <span className="max-w-full shrink-0 truncate">{name}</span>
        </h2>
        {file.hunks.length === 0 ? null : <Counts {...countLines([file])} />}
      </header>
      {file.hunks.length === 0 ? (
        <p className="px-3 py-6 text-sm text-muted-foreground">
          No lines to show. The file is empty, binary or too large, or it may hold secrets.
        </p>
      ) : (
        <div className="font-mono text-small leading-5">
          {file.hunks.map((hunk, index) => (
            <Hunk key={index} hunk={hunk} path={file.path} isSplit={isSplit} gutter={gutter} />
          ))}
        </div>
      )}
    </article>
  );
}
