import { Button } from "@/components/ui/button";
import { CodeTokens } from "@/features/files/code-tokens";
import { languageForPath } from "@/features/files/file-language";
import { useHighlighted } from "@/features/files/use-highlighted";
import { cn } from "@/lib/utils";
import type { DiffHunk, FileChange } from "@pi-canopy/shared/changes/changes";
import type { ReviewSide } from "@pi-canopy/shared/review/review-comment";
import { PlusIcon } from "lucide-react";
import { Fragment, useMemo, useRef, useState, type ReactNode } from "react";
import type { HighlightToken } from "streamdown";
import {
  countLines,
  hunkHeader,
  numberedLines,
  splitPath,
  splitRows,
  type NumberedLine,
} from "./changes-model";
import { hasLines, numberOn, pickLines, type PickedLines } from "./comments/comments-model";
import { useLinePicker } from "./comments/use-line-picker";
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

/** A line's number. Picking it comments on the line; `isCopy` is the second one of the same line. */
function LineNumber({
  line,
  shown,
  gutter,
  canPick,
  isCopy = false,
  isFirst = false,
}: {
  line: NumberedLine;
  shown: number;
  gutter: string;
  canPick: boolean;
  isCopy?: boolean;
  /** The hunk's tab stop; the arrow keys reach the other lines. */
  isFirst?: boolean;
}) {
  const style = { width: gutter, boxSizing: "content-box" } as const;
  if (!canPick) {
    return (
      <span aria-hidden className={NUMBER} style={style}>
        {shown}
      </span>
    );
  }
  // An unchanged line has one comment place, on the side that is still there (RV-4a).
  const side = line.kind === "remove" ? "old" : "new";
  const number = line.kind === "remove" ? line.oldLine : line.newLine;
  return (
    <button
      type="button"
      data-line-handle
      data-side={side}
      data-line={number}
      aria-hidden={isCopy || undefined}
      tabIndex={isFirst && !isCopy ? 0 : -1}
      aria-label={`Comment on ${line.kind === "remove" ? "removed line" : "line"} ${number}`}
      style={style}
      className={cn(
        NUMBER,
        "group/number relative flex cursor-pointer items-start justify-end outline-none [-webkit-touch-callout:none] group-hover/line:text-foreground focus-visible:text-foreground",
      )}
    >
      {shown}
      <PlusIcon
        aria-hidden
        className="absolute top-0.5 -right-2 size-4 rounded bg-primary p-0.5 text-primary-foreground opacity-0 group-hover/line:opacity-100 group-focus-visible/number:opacity-100 pointer-coarse:hidden"
      />
    </button>
  );
}

const ROW = "group/line data-picked:bg-primary/20";

/** Only the side the range is on: the other side's lines are not in the comment. */
const PICKED_CELL = {
  old: "group-data-[picked=old]/row:bg-primary/20",
  new: "group-data-[picked=new]/row:bg-primary/20",
} as const satisfies Record<ReviewSide, string>;

function SplitCell({
  side,
  line,
  number,
  tokens,
}: {
  side: ReviewSide;
  line: NumberedLine | null;
  number: ReactNode;
  tokens: readonly HighlightToken[];
}) {
  if (line === null) return <div className="bg-muted/40" />;
  return (
    <div
      data-kind={line.kind}
      className={cn("group/line flex min-w-0 pl-2", TINT[line.kind], PICKED_CELL[side])}
    >
      {number}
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

/** Something shown under the last of the lines it is about. */
export type LineNote = {
  readonly key: string;
  readonly at: PickedLines;
  readonly content: ReactNode;
};

export type PickLines = (at: PickedLines, lines: readonly NumberedLine[]) => void;

type HunkProps = {
  hunk: DiffHunk;
  path: string;
  isSplit: boolean;
  gutter: string;
  notes: readonly LineNote[];
  /** The lines of the comment that is being written: a pick with Shift stretches them. */
  openAt: PickedLines | undefined;
  onPick: PickLines | undefined;
};

function Hunk({ hunk, path, isSplit, gutter, notes, openAt, onPick }: HunkProps) {
  const sides = useSides(hunk, path);
  const lines = useMemo(() => numberedLines(hunk), [hunk]);
  const rows = useMemo(
    () => (isSplit ? splitRows(lines) : lines.map((line) => ({ line }))),
    [isSplit, lines],
  );
  const [showsAll, setShowsAll] = useState(false);
  const limit = showsAll ? rows.length : ROWS_SHOWN;
  const element = useRef<HTMLDivElement>(null);
  const canPick = onPick !== undefined;
  const picker = useLinePicker({
    hunk: element,
    onPick: ({ side, from, to, extends: isExtending }) => {
      const open = isExtending && openAt?.side === side ? openAt : undefined;
      const at =
        (open !== undefined && hasLines(lines, open)
          ? pickLines({
              path,
              lines,
              side,
              from: Math.min(open.line, from, to),
              to: Math.max(open.endLine ?? open.line, from, to),
            })
          : undefined) ?? pickLines({ path, lines, side, from, to });
      if (at !== undefined) onPick?.(at, lines);
    },
  });
  const here = notes.filter(({ at }) => hasLines(lines, at));
  const notesUnder = (numbers: { old: number | undefined; new: number | undefined }) =>
    here
      .filter(({ at }) => numbers[at.side] === (at.endLine ?? at.line))
      .map(({ key, content }) => (
        <div key={key} className="border-y bg-background p-2 lg:pl-12">
          {content}
        </div>
      ));
  return (
    <div ref={element} {...(canPick ? picker : {})}>
      <p className="flex flex-wrap gap-x-3 bg-muted/60 px-3 py-1 text-muted-foreground">
        <span className="select-none">{hunkHeader(hunk)}</span>
        <span>
          Turn {hunk.turn}
          {hunk.commit === null ? null : ` · ${hunk.commit.slice(0, 7)}`}
        </span>
      </p>
      {rows.slice(0, limit).map((row, index) => {
        if ("line" in row) {
          const { line } = row;
          const numbers = { old: numberOn(line, "old"), new: numberOn(line, "new") };
          return (
            <Fragment key={index}>
              <div
                data-testid="diff-row"
                data-kind={line.kind}
                data-old={numbers.old}
                data-new={numbers.new}
                className={cn("flex pl-2", TINT[line.kind], ROW)}
              >
                <LineNumber
                  line={line}
                  shown={numbers.new ?? numbers.old ?? 0}
                  gutter={gutter}
                  canPick={canPick}
                  isFirst={index === 0}
                />
                <Sign kind={line.kind} />
                <Code line={line} tokens={tokensOf(line, hunk, sides)} />
              </div>
              {notesUnder(numbers)}
            </Fragment>
          );
        }
        const numbers = { old: row.old?.oldLine, new: row.new?.newLine };
        return (
          <Fragment key={index}>
            <div
              data-testid="diff-row"
              data-old={numbers.old}
              data-new={numbers.new}
              className="group/row grid grid-cols-2"
            >
              <SplitCell
                side="old"
                line={row.old}
                number={
                  row.old === null ? null : (
                    <LineNumber
                      line={row.old}
                      shown={row.old.oldLine}
                      gutter={gutter}
                      canPick={canPick}
                      isCopy={row.old.kind === "context"}
                      isFirst={index === 0}
                    />
                  )
                }
                tokens={row.old === null ? [] : (sides.old[row.old.oldLine - hunk.oldStart] ?? [])}
              />
              <div className="flex min-w-0 flex-col border-l *:flex-1">
                <SplitCell
                  side="new"
                  line={row.new}
                  number={
                    row.new === null ? null : (
                      <LineNumber
                        line={row.new}
                        shown={row.new.newLine}
                        gutter={gutter}
                        canPick={canPick}
                        isFirst={index === 0 && row.old?.kind !== "remove"}
                      />
                    )
                  }
                  tokens={row.new === null ? [] : tokensOf(row.new, hunk, sides)}
                />
              </div>
            </div>
            {notesUnder(numbers)}
          </Fragment>
        );
      })}
      {rows.length <= limit ? null : (
        <div className="border-t p-2 text-center font-sans">
          <Button type="button" size="sm" variant="outline" onClick={() => setShowsAll(true)}>
            Show all {rows.length.toLocaleString()} lines
          </Button>
        </div>
      )}
    </div>
  );
}

/** One file's changes: side by side where there is room, one column on a phone. */
export function FileDiff({
  file,
  isSplit,
  notes = [],
  openAt,
  onPick,
}: {
  file: FileChange;
  isSplit: boolean;
} & Partial<Pick<HunkProps, "notes" | "openAt" | "onPick">>) {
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
            <Hunk
              key={index}
              hunk={hunk}
              path={file.path}
              isSplit={isSplit}
              gutter={gutter}
              notes={notes}
              openAt={openAt}
              onPick={onPick}
            />
          ))}
        </div>
      )}
    </article>
  );
}
