/**
 * Colours for tree-sitter highlight captures (`@keyword`, `@function.method`, …), in the same
 * palette as the transcript's Shiki theme (`code-theme.ts`): dark first-class, light for the base
 * colour. Tree-sitter names what each identifier is, so properties and parameters get their own
 * colours here, where Shiki's regex grammars mostly left them as body text.
 */

export interface CaptureStyle {
  readonly light: string;
  readonly dark: string;
  readonly italic?: true;
}

const COMMENT: CaptureStyle = { light: "#6e7781", dark: "#8f8984", italic: true };
const KEYWORD: CaptureStyle = { light: "#cf222e", dark: "#ff8f57" };
const PUNCTUATION: CaptureStyle = { light: "#57606a", dark: "#b3ada8" };
const STRING: CaptureStyle = { light: "#0a3069", dark: "#b5d9a8" };
const CONSTANT: CaptureStyle = { light: "#0550ae", dark: "#f2bc8d" };
const TYPE: CaptureStyle = { light: "#953800", dark: "#9fcbe8" };
const FUNCTION: CaptureStyle = { light: "#8250df", dark: "#f0dcb4" };
const PROPERTY: CaptureStyle = { light: "#1b7c83", dark: "#c9b7e8" };
const PARAMETER: CaptureStyle = { light: "#a40e26", dark: "#e8b4b8" };

/**
 * Styles by capture name. A name not listed falls back to its parent (`function.method.call` →
 * `function.method` → `function`); `null` means body text, which still paints over an outer
 * capture (an `@embedded` expression inside a template string reads as code, not string).
 */
const STYLES: Readonly<Record<string, CaptureStyle | null>> = {
  comment: COMMENT,
  keyword: KEYWORD,
  conditional: KEYWORD,
  repeat: KEYWORD,
  include: KEYWORD,
  exception: KEYWORD,
  storageclass: KEYWORD,
  tag: KEYWORD,
  "punctuation.special": KEYWORD,
  operator: PUNCTUATION,
  punctuation: PUNCTUATION,
  "punctuation.special.template": PUNCTUATION,
  string: STRING,
  "string.special": CONSTANT,
  "string.escape": CONSTANT,
  "string.regexp": CONSTANT,
  escape: CONSTANT,
  character: STRING,
  number: CONSTANT,
  float: CONSTANT,
  boolean: CONSTANT,
  constant: CONSTANT,
  "constant.builtin": CONSTANT,
  attribute: CONSTANT,
  label: CONSTANT,
  type: TYPE,
  "type.builtin": TYPE,
  constructor: TYPE,
  module: TYPE,
  namespace: TYPE,
  function: FUNCTION,
  method: FUNCTION,
  property: PROPERTY,
  field: PROPERTY,
  "variable.member": PROPERTY,
  "variable.parameter": PARAMETER,
  parameter: PARAMETER,
  "variable.builtin": CONSTANT,
  variable: null,
  embedded: null,
};

/** The style for `capture`, its nearest listed parent's, or undefined when nothing matches. */
export function styleForCapture(capture: string): CaptureStyle | null | undefined {
  for (let name = capture; ; name = name.slice(0, name.lastIndexOf("."))) {
    if (Object.hasOwn(STYLES, name)) return STYLES[name];
    if (!name.includes(".")) return undefined;
  }
}

/**
 * How specific a capture is, for a node that several patterns capture. The grammars order their
 * patterns differently (Python and JavaScript list `(identifier) @variable` first, Go lists
 * `@function.method` before `@property`), so neither the first nor the last pattern is a safe
 * winner. Builtins beat constants beat functions beat types beat properties beat plain variables.
 */
export function captureRank(capture: string): number {
  if (capture.includes(".builtin")) return 90;
  for (const [prefix, rank] of RANKS) {
    if (capture === prefix || capture.startsWith(`${prefix}.`)) return rank;
  }
  return 50;
}

/** Most specific prefix first: `variable.parameter` must match before `variable`. */
const RANKS: ReadonlyArray<readonly [prefix: string, rank: number]> = [
  ["constant", 80],
  ["function", 70],
  ["method", 70],
  ["constructor", 60],
  ["type", 55],
  ["module", 55],
  ["namespace", 55],
  ["variable.parameter", 40],
  ["parameter", 40],
  ["variable.member", 30],
  ["property", 30],
  ["field", 30],
  ["variable", 10],
];
