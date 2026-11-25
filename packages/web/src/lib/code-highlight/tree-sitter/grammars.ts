/**
 * The languages tree-sitter highlights, each with its grammar (`.wasm`, from the grammar's npm
 * package) and Neovim's highlight queries (`nvim/<language>.scm`, from nvim-treesitter). Everything here is a dynamic import, so nothing of a grammar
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
  /** Highlight queries, concatenated in order. */
  readonly queries: () => Promise<string[]>;
}

const raw = (module: Promise<{ default: string }>) => module.then((loaded) => loaded.default);
const single = (module: Promise<{ default: string }>) => raw(module).then((query) => [query]);

export const GRAMMARS: Readonly<Record<TreeSitterLanguage, Grammar>> = {
  typescript: {
    wasm: () => raw(import("tree-sitter-typescript/tree-sitter-typescript.wasm?url")),
    queries: () => single(import("./nvim/typescript.scm?raw")),
  },
  tsx: {
    wasm: () => raw(import("tree-sitter-typescript/tree-sitter-tsx.wasm?url")),
    queries: () => single(import("./nvim/tsx.scm?raw")),
  },
  javascript: {
    wasm: () => raw(import("tree-sitter-javascript/tree-sitter-javascript.wasm?url")),
    queries: () => single(import("./nvim/javascript.scm?raw")),
  },
  python: {
    wasm: () => raw(import("tree-sitter-python/tree-sitter-python.wasm?url")),
    queries: () => single(import("./nvim/python.scm?raw")),
  },
  go: {
    wasm: () => raw(import("tree-sitter-go/tree-sitter-go.wasm?url")),
    queries: () => single(import("./nvim/go.scm?raw")),
  },
  rust: {
    wasm: () => raw(import("tree-sitter-rust/tree-sitter-rust.wasm?url")),
    queries: () => single(import("./nvim/rust.scm?raw")),
  },
  bash: {
    wasm: () => raw(import("tree-sitter-bash/tree-sitter-bash.wasm?url")),
    queries: () => single(import("./nvim/bash.scm?raw")),
  },
  json: {
    wasm: () => raw(import("tree-sitter-json/tree-sitter-json.wasm?url")),
    queries: () => single(import("./nvim/json.scm?raw")),
  },
  css: {
    wasm: () => raw(import("tree-sitter-css/tree-sitter-css.wasm?url")),
    queries: () => single(import("./nvim/css.scm?raw")),
  },
};
