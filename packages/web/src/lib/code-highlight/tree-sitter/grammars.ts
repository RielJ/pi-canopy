/**
 * The languages tree-sitter highlights, each with its grammar (`.wasm`) and highlight queries, both
 * from the grammar's own npm package. Everything here is a dynamic import, so nothing of a grammar
 * reaches the main bundle until a block in that language is shown.
 */

export type TreeSitterLanguage =
  | "typescript"
  | "tsx"
  | "javascript"
  | "python"
  | "go"
  | "rust"
  | "bash"
  | "json"
  | "css";

/** Fence and Shiki language names that map onto a tree-sitter grammar. */
const ALIASES: Readonly<Record<string, TreeSitterLanguage>> = {
  typescript: "typescript",
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  javascript: "javascript",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "javascript",
  python: "python",
  py: "python",
  go: "go",
  golang: "go",
  rust: "rust",
  rs: "rust",
  bash: "bash",
  sh: "bash",
  shell: "bash",
  shellscript: "bash",
  zsh: "bash",
  json: "json",
  jsonc: "json",
  css: "css",
};

/** The tree-sitter grammar for a fence or Shiki language name, or null when there is none. */
export function treeSitterLanguage(language: string): TreeSitterLanguage | null {
  const key = language.trim().toLowerCase();
  return Object.hasOwn(ALIASES, key) ? (ALIASES[key] ?? null) : null;
}

export interface Grammar {
  /** A URL to fetch the grammar from, or its bytes. */
  readonly wasm: () => Promise<string | Uint8Array>;
  /** Highlight queries, concatenated in order (TypeScript extends JavaScript's). */
  readonly queries: () => Promise<string[]>;
}

const raw = (module: Promise<{ default: string }>) => module.then((loaded) => loaded.default);
const single = (module: Promise<{ default: string }>) => raw(module).then((query) => [query]);

const JS_QUERIES = () => raw(import("tree-sitter-javascript/queries/highlights.scm?raw"));
const JSX_QUERIES = () => raw(import("tree-sitter-javascript/queries/highlights-jsx.scm?raw"));
const TS_QUERIES = () => raw(import("tree-sitter-typescript/queries/highlights.scm?raw"));

export const GRAMMARS: Readonly<Record<TreeSitterLanguage, Grammar>> = {
  typescript: {
    wasm: () => raw(import("tree-sitter-typescript/tree-sitter-typescript.wasm?url")),
    queries: () => Promise.all([JS_QUERIES(), TS_QUERIES()]),
  },
  tsx: {
    wasm: () => raw(import("tree-sitter-typescript/tree-sitter-tsx.wasm?url")),
    queries: () => Promise.all([JS_QUERIES(), JSX_QUERIES(), TS_QUERIES()]),
  },
  javascript: {
    wasm: () => raw(import("tree-sitter-javascript/tree-sitter-javascript.wasm?url")),
    queries: () => Promise.all([JS_QUERIES(), JSX_QUERIES()]),
  },
  python: {
    wasm: () => raw(import("tree-sitter-python/tree-sitter-python.wasm?url")),
    queries: () => single(import("tree-sitter-python/queries/highlights.scm?raw")),
  },
  go: {
    wasm: () => raw(import("tree-sitter-go/tree-sitter-go.wasm?url")),
    queries: () => single(import("tree-sitter-go/queries/highlights.scm?raw")),
  },
  rust: {
    wasm: () => raw(import("tree-sitter-rust/tree-sitter-rust.wasm?url")),
    queries: () => single(import("tree-sitter-rust/queries/highlights.scm?raw")),
  },
  bash: {
    wasm: () => raw(import("tree-sitter-bash/tree-sitter-bash.wasm?url")),
    queries: () => single(import("tree-sitter-bash/queries/highlights.scm?raw")),
  },
  json: {
    wasm: () => raw(import("tree-sitter-json/tree-sitter-json.wasm?url")),
    queries: () => single(import("tree-sitter-json/queries/highlights.scm?raw")),
  },
  css: {
    wasm: () => raw(import("tree-sitter-css/tree-sitter-css.wasm?url")),
    queries: () => single(import("tree-sitter-css/queries/highlights.scm?raw")),
  },
};
