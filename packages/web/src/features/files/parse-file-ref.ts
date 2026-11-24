/** Lines selected by a reference's `:12`, `:12-20` or `#L12` suffix; 1-based and inclusive. */
export type LineRange = { readonly start: number; readonly end: number };

/** A file a reply or tool call names: the path as written, and the lines it points at. */
export type FileRef = { readonly path: string; readonly lines?: LineRange };

/**
 * The part of `lines` a file of `lineCount` lines has: the end is cut to the last line, and a
 * range that starts past the end is dropped (a reply can name lines a later edit removed).
 */
export function clampLineRange(
  lines: LineRange | undefined,
  lineCount: number,
): LineRange | undefined {
  if (lines === undefined || lines.start > lineCount) return undefined;
  return { start: lines.start, end: Math.min(lines.end, lineCount) };
}

/**
 * Extensions a bare file name (no `/`) must end in to count as a file (spec W10.7): source,
 * config and docs. A bare `canopy.session` or `Std.Map` stays code.
 */
const SOURCE_EXTENSIONS: ReadonlySet<string> = new Set([
  "c",
  "cc",
  "cjs",
  "cpp",
  "cs",
  "css",
  "cts",
  "env",
  "go",
  "h",
  "hpp",
  "html",
  "java",
  "js",
  "json",
  "jsonc",
  "jsx",
  "kt",
  "lock",
  "lua",
  "md",
  "mdx",
  "mjs",
  "mts",
  "php",
  "py",
  "rb",
  "rs",
  "scss",
  "sexp",
  "sh",
  "sql",
  "svelte",
  "svg",
  "swift",
  "toml",
  "ts",
  "tsx",
  "txt",
  "vue",
  "xml",
  "yaml",
  "yml",
  "zig",
  "zsh",
]);

/** `:12`, `:12-20`, `:12:5` (line and column), `#L12`, `#L12-20`, `#L12-L20`, at the very end. */
const LINE_SUFFIX = /(?::(\d+)(?:-(\d+)|:\d+)?|#L(\d+)(?:-L?(\d+))?)$/;

/**
 * Characters a path may use. No whitespace, quotes, globs, braces or shell expansion, so a
 * command (`git log -3`), a glob (`src/**\/*.ts`) or `$HOME/x` is not a file.
 */
const PATH_CHARS = /^[\w@%+=,.\-/]+$/;

/** A last segment with an extension: a name, a dot, and 1-10 letters or digits with a letter. */
const FILE_NAME = /^.*[^.]\.([A-Za-z0-9]*[A-Za-z][A-Za-z0-9]*)$/;

function lineRange(startText: string, endText: string | undefined): LineRange | null {
  const start = Number(startText);
  const end = endText === undefined ? start : Number(endText);
  if (start < 1 || end < start) return null;
  return { start, end };
}

/**
 * The file `text` names, or null when it is not a path (spec W10.7). A path either contains `/`
 * and its last segment has an extension, or is a bare file name with a known source extension.
 * A trailing `:12`, `:12-20` or `#L12` selects lines.
 */
export function parseFileRef(text: string): FileRef | null {
  let path = text.trim();
  let lines: LineRange | undefined;

  const suffix = LINE_SUFFIX.exec(path);
  if (suffix !== null) {
    const start = suffix[1] ?? suffix[3];
    if (start === undefined) return null;
    const range = lineRange(start, suffix[2] ?? suffix[4]);
    if (range === null) return null;
    lines = range;
    path = path.slice(0, suffix.index);
  }

  if (!PATH_CHARS.test(path)) return null;
  const segments = path.split("/");
  const name = segments.at(-1) ?? "";
  // Empty segments: `a//b` or a trailing `/` (a directory). A leading `/` is an absolute path.
  if (segments.slice(1).some((segment) => segment === "")) return null;

  const extension = FILE_NAME.exec(name)?.[1];
  if (extension === undefined || extension.length > 10) return null;
  if (segments.length === 1 && !SOURCE_EXTENSIONS.has(extension.toLowerCase())) return null;

  return lines === undefined ? { path } : { path, lines };
}
