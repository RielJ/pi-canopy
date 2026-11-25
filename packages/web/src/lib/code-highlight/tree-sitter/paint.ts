import type { HighlightResult, HighlightToken } from "streamdown";
import { captureRank, styleForCapture, type CaptureStyle } from "./capture-theme";

/** One tree-sitter capture, reduced to what painting needs. Offsets are UTF-16 code units. */
export interface Capture {
  readonly name: string;
  readonly start: number;
  readonly end: number;
  readonly patternIndex: number;
}

/**
 * `code` as streamdown/Shiki token rows, coloured by `captures`.
 *
 * Several patterns can capture one node; the most specific capture wins (`captureRank`), then the
 * later pattern. Nested nodes paint over their parents, so an escape inside a string keeps its own
 * colour. Rows follow Shiki's rule: split on every newline, so a final newline leaves one empty row.
 */
export function paint(code: string, captures: readonly Capture[]): HighlightResult {
  const styles = styleRuns(code.length, chooseCaptures(captures));
  const tokens: HighlightToken[][] = [];
  let lineStart = 0;
  for (const line of code.split("\n")) {
    const end = lineStart + line.length;
    // A CRLF file keeps its \r out of the tokens, as Shiki does.
    const contentEnd = line.endsWith("\r") ? end - 1 : end;
    tokens.push(lineTokens(code, styles, lineStart, contentEnd));
    lineStart = end + 1;
  }
  return { bg: "transparent", fg: "inherit", tokens };
}

/** The winning capture for each captured node, outer nodes first so inner ones paint over them. */
function chooseCaptures(captures: readonly Capture[]): Capture[] {
  const best = new Map<string, Capture>();
  for (const capture of captures) {
    if (capture.end <= capture.start || styleForCapture(capture.name) === undefined) continue;
    const key = `${capture.start}:${capture.end}`;
    const current = best.get(key);
    if (current === undefined || beats(capture, current)) best.set(key, capture);
  }
  return [...best.values()].sort((a, b) => a.start - b.start || b.end - a.end);
}

function beats(candidate: Capture, current: Capture): boolean {
  const order = captureRank(candidate.name) - captureRank(current.name);
  return order > 0 || (order === 0 && candidate.patternIndex > current.patternIndex);
}

/** The style at every code unit: null for body text. */
function styleRuns(length: number, chosen: readonly Capture[]): Array<CaptureStyle | null> {
  const styles = Array.from({ length }, (): CaptureStyle | null => null);
  for (const capture of chosen) {
    const style = styleForCapture(capture.name) ?? null;
    styles.fill(style, capture.start, Math.min(capture.end, length));
  }
  return styles;
}

function lineTokens(
  code: string,
  styles: ReadonlyArray<CaptureStyle | null>,
  start: number,
  end: number,
): HighlightToken[] {
  const tokens: HighlightToken[] = [];
  let runStart = start;
  for (let index = start + 1; index <= end; index++) {
    if (index < end && styles[index] === styles[runStart]) continue;
    tokens.push(token(code.slice(runStart, index), styles[runStart] ?? null, runStart));
    runStart = index;
  }
  return tokens;
}

function token(content: string, style: CaptureStyle | null, offset: number): HighlightToken {
  if (style === null) return { content, color: "inherit", htmlStyle: {}, offset };
  const htmlStyle: Record<string, string> = { "--shiki-dark": style.dark };
  if (style.italic) htmlStyle["font-style"] = "italic";
  return { content, color: style.light, htmlStyle, offset };
}
