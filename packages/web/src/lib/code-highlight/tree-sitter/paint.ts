import type { HighlightResult, HighlightToken } from "streamdown";
import { CODE_FOREGROUND, styleForCapture, type CaptureStyle } from "./capture-theme";

/** Neovim's treesitter highlight priority (`vim.hl.priorities.treesitter`). */
export const DEFAULT_PRIORITY = 100;

/** One tree-sitter capture, reduced to what painting needs. Offsets are UTF-16 code units. */
export interface Capture {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly patternIndex: number;
  /** `#set! priority N` on the pattern, else `DEFAULT_PRIORITY`. */
  readonly priority?: number;
}

/** A character's look after every layer: a colour, plus italic or bold. */
interface Cell {
  readonly color: string;
  readonly italic: boolean;
  readonly bold: boolean;
}

/**
 * `code` as streamdown/Shiki token rows, coloured the way Neovim draws the same captures.
 *
 * Neovim lays each capture down as one highlight, in order of priority, then position: an outer
 * node before the nodes inside it, and for one node, its patterns in query order. Each layer sets
 * the colour, and adds italic or bold without clearing what lies below. Text no capture colours
 * gets Neovim's `Normal` foreground. Rows follow Shiki's rule: split on every newline, so a final
 * newline leaves one empty row.
 */
export function paint(code: string, captures: readonly Capture[], language = ""): HighlightResult {
  const cells = layer(code.length, captures, language);
  const tokens: HighlightToken[][] = [];
  let lineStart = 0;
  for (const line of code.split("\n")) {
    const end = lineStart + line.length;
    // A CRLF file keeps its \r out of the tokens, as Shiki does.
    const contentEnd = line.endsWith("\r") ? end - 1 : end;
    tokens.push(lineTokens(code, cells, lineStart, contentEnd));
    lineStart = end + 1;
  }
  return { bg: "transparent", fg: CODE_FOREGROUND, tokens };
}

const PLAIN: Cell = { color: CODE_FOREGROUND, italic: false, bold: false };

function layer(length: number, captures: readonly Capture[], language: string): Cell[] {
  const cells = Array.from({ length }, (): Cell => PLAIN);
  const styled = captures
    .filter((capture) => capture.end > capture.start)
    .flatMap((capture) => {
      const style = styleForCapture(capture.name, language);
      return style === undefined ? [] : [{ capture, style }];
    })
    .sort(
      ({ capture: a }, { capture: b }) =>
        (a.priority ?? DEFAULT_PRIORITY) - (b.priority ?? DEFAULT_PRIORITY) ||
        a.start - b.start ||
        b.end - a.end ||
        a.patternIndex - b.patternIndex,
    );
  // One Cell object per distinct look, so runs compare by identity.
  const interned = new Map<string, Cell>([[key(PLAIN), PLAIN]]);
  for (const { capture, style } of styled) {
    const end = Math.min(capture.end, length);
    for (let index = capture.start; index < end; index++) {
      cells[index] = over(cells[index] ?? PLAIN, style, interned);
    }
  }
  return cells;
}

function over(below: Cell, style: CaptureStyle, interned: Map<string, Cell>): Cell {
  const next = {
    color: style.color,
    italic: below.italic || style.italic === true,
    bold: below.bold || style.bold === true,
  };
  const id = key(next);
  const existing = interned.get(id);
  if (existing !== undefined) return existing;
  interned.set(id, next);
  return next;
}

const key = (cell: Cell) => `${cell.color}|${cell.italic ? "i" : ""}|${cell.bold ? "b" : ""}`;

function lineTokens(
  code: string,
  cells: readonly Cell[],
  start: number,
  end: number,
): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  let runStart = start;
  for (let index = start + 1; index <= end; index++) {
    if (index < end && cells[index] === cells[runStart]) continue;
    tokens.push(token(code.slice(runStart, index), cells[runStart] ?? PLAIN, runStart));
    runStart = index;
  }
  return tokens;
}

/** The same colour in light and dark mode: code always sits on a dark surface. */
function token(content: string, cell: Cell, offset: number): HighlightToken {
  const htmlStyle: Record<string, string> = { "--shiki-dark": cell.color };
  if (cell.italic) htmlStyle["font-style"] = "italic";
  if (cell.bold) htmlStyle["font-weight"] = "bold";
  return { content, color: cell.color, htmlStyle, offset };
}
