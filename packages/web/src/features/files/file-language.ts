import type { BundledLanguage } from "streamdown";

/** Shiki grammars by file extension; anything else shows plain. */
const LANGUAGE_BY_EXTENSION = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  json: "json",
  jsonc: "jsonc",
  md: "markdown",
  mdx: "mdx",
  css: "css",
  scss: "scss",
  html: "html",
  vue: "vue",
  svelte: "svelte",
  py: "python",
  rb: "ruby",
  go: "go",
  rs: "rust",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  hpp: "cpp",
  cs: "csharp",
  php: "php",
  sh: "shellscript",
  bash: "shellscript",
  zsh: "shellscript",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  sql: "sql",
  graphql: "graphql",
  lua: "lua",
  ex: "elixir",
  exs: "elixir",
  sexp: "lisp",
  clj: "clojure",
  zig: "zig",
  dockerfile: "docker",
  xml: "xml",
  svg: "xml",
} satisfies Record<string, BundledLanguage>;

function isKnownExtension(ext: string): ext is keyof typeof LANGUAGE_BY_EXTENSION {
  return Object.hasOwn(LANGUAGE_BY_EXTENSION, ext);
}

/** The Shiki language for `path`, or null to show it plain. */
export function languageForPath(path: string): BundledLanguage | null {
  const name = path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const ext = name === "dockerfile" ? name : name.slice(name.lastIndexOf(".") + 1);
  return isKnownExtension(ext) ? LANGUAGE_BY_EXTENSION[ext] : null;
}
