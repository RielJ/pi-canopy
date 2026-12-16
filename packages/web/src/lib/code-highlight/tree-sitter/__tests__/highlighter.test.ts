import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type { HighlightResult } from "streamdown";
import { describe, expect, it } from "vitest";
import { CODE_FOREGROUND, styleForCapture } from "../capture-theme";
import { GRAMMARS, treeSitterLanguage, type TreeSitterLanguage } from "../grammars";
import { createTreeSitterHighlighter } from "../highlighter";
import { paint } from "../paint";

const require = createRequire(import.meta.url);

/** The real grammars, with each `.wasm` read from disk instead of fetched by URL. */
const WASM_FILES: Record<TreeSitterLanguage, string> = {
  typescript: "tree-sitter-typescript/tree-sitter-typescript.wasm",
  tsx: "tree-sitter-typescript/tree-sitter-tsx.wasm",
  javascript: "tree-sitter-javascript/tree-sitter-javascript.wasm",
  python: "tree-sitter-python/tree-sitter-python.wasm",
  go: "tree-sitter-go/tree-sitter-go.wasm",
  rust: "tree-sitter-rust/tree-sitter-rust.wasm",
  bash: "tree-sitter-bash/tree-sitter-bash.wasm",
  json: "tree-sitter-json/tree-sitter-json.wasm",
  css: "tree-sitter-css/tree-sitter-css.wasm",
};

const highlighter = createTreeSitterHighlighter({
  init: async () => {
    const module = await import("web-tree-sitter");
    await module.Parser.init();
    return module;
  },
  grammars: Object.fromEntries(
    Object.entries(GRAMMARS).map(([language, grammar]) => [
      language,
      {
        ...grammar,
        wasm: async () =>
          new Uint8Array(
            await readFile(require.resolve(WASM_FILES[language as TreeSitterLanguage])),
          ),
      },
    ]),
  ) as typeof GRAMMARS,
});

async function highlight(code: string, language: TreeSitterLanguage): Promise<HighlightResult> {
  await highlighter.ready(language);
  const result = highlighter.highlightNow(code, language);
  if (result === null) throw new Error(`${language} did not load`);
  return result;
}

/** The dark colour of the first token whose text is exactly `text`. */
function darkColour(result: HighlightResult, text: string): string | undefined {
  const token = result.tokens.flat().find((candidate) => candidate.content === text);
  if (token === undefined) throw new Error(`no token "${text}"`);
  return token.htmlStyle?.["--shiki-dark"];
}

/** The colour Neovim gives `capture` in `language`. */
const colour = (capture: string, language = "") => styleForCapture(capture, language)?.color;

describe("tree-sitter highlighting with Neovim's queries", () => {
  it("colours Go methods, fields and types by what they are", async () => {
    const result = await highlight(
      "package x\n\ntype Stats struct { Hits uint64 }\n\nfunc (s Stats) Rate() float64 { return float64(s.Hits) }\n",
      "go",
    );
    expect(darkColour(result, "Rate")).toBe(colour("function.method", "go"));
    expect(darkColour(result, "Hits")).toBe(colour("variable.member", "go"));
    expect(darkColour(result, "Stats")).toBe(colour("type", "go"));
    expect(darkColour(result, "func")).toBe(colour("keyword.function", "go"));
    expect(darkColour(result, "float64")).toBe(colour("type.builtin", "go"));
  });

  it("applies the lua-match predicates nvim-treesitter's Python queries rely on", async () => {
    const result = await highlight(
      "class Severity(Enum):\n    def parse(self, text):\n        print(len(text))\n        return MAX_BATCH\n",
      "python",
    );
    expect(darkColour(result, "print")).toBe(colour("function.builtin", "python"));
    // `^[A-Z][A-Z_0-9]*$`, rewritten from Lua to a JavaScript regex.
    expect(darkColour(result, "MAX_BATCH")).toBe(colour("constant", "python"));
    expect(darkColour(result, "Severity")).toBe(colour("type", "python"));
    expect(darkColour(result, "parse")).toBe(colour("function.method", "python"));
    expect(darkColour(result, "text")).toBe(colour("variable.parameter", "python"));
  });

  it("keeps keywords from a list that held one the npm grammar lacks", async () => {
    // nvim-treesitter's list also has `except*`, which this python grammar has no token for.
    const result = await highlight("try:\n    pass\nexcept E:\n    raise\n", "python");
    expect(darkColour(result, "except")).toBe(colour("keyword.exception", "python"));
  });

  it("colours TypeScript constants, properties and parameters", async () => {
    const result = await highlight(
      "const PRIORITY = { low: 1 };\nfunction push(item: string): void { console.log(item); }\n",
      "typescript",
    );
    expect(darkColour(result, "PRIORITY")).toBe(colour("constant", "typescript"));
    expect(darkColour(result, "low")).toBe(colour("property", "typescript"));
    expect(darkColour(result, "item")).toBe(colour("variable.parameter", "typescript"));
    expect(darkColour(result, "log")).toBe(colour("function.method.call", "typescript"));
    expect(darkColour(result, "string")).toBe(colour("type.builtin", "typescript"));
  });

  it("keeps offsets right after non-ASCII text", async () => {
    const result = await highlight('const label = "héllo 🌳";\nconst done = true;\n', "typescript");
    expect(darkColour(result, '"héllo 🌳"')).toBe(colour("string", "typescript"));
    expect(darkColour(result, "true")).toBe(colour("boolean", "typescript"));
  });

  it("loads every grammar and its queries", async () => {
    for (const language of Object.keys(GRAMMARS) as TreeSitterLanguage[]) {
      const result = await highlight("x", language);
      expect(
        result.tokens
          .flat()
          .map((token) => token.content)
          .join(""),
      ).toBe("x");
    }
  });

  it("returns null for a language that has not loaded yet", () => {
    const fresh = createTreeSitterHighlighter({
      init: () => new Promise(() => {}),
      grammars: GRAMMARS,
    });
    expect(fresh.highlightNow("let x = 1", "rust")).toBeNull();
  });
});

describe("paint", () => {
  it("splits rows like Shiki: a final newline leaves one empty row, and CR stays out", () => {
    const result = paint("a\r\nb\n", []);
    expect(result.tokens.map((row) => row.map((token) => token.content))).toEqual([
      ["a"],
      ["b"],
      [],
    ]);
  });

  it("gives uncaptured text Neovim's Normal colour in both modes", () => {
    const [token] = paint("x", []).tokens[0] ?? [];
    expect(token?.color).toBe(CODE_FOREGROUND);
    expect(token?.htmlStyle?.["--shiki-dark"]).toBe(CODE_FOREGROUND);
  });

  it("lets an inner capture paint over its parent", () => {
    // "a\nb" as a string node, with the escape \n inside it.
    const code = '"a\\nb"';
    const result = paint(code, [
      { name: "string", start: 0, end: code.length, patternIndex: 5 },
      { name: "string.escape", start: 2, end: 4, patternIndex: 1 },
    ]);
    expect(
      result.tokens[0]?.map((token) => [token.content, token.htmlStyle?.["--shiki-dark"]]),
    ).toEqual([
      ['"a', colour("string")],
      ["\\n", colour("string.escape")],
      ['b"', colour("string")],
    ]);
  });

  it("lets the later pattern win on one node, as Neovim does", () => {
    const result = paint("Foo", [
      { name: "type", start: 0, end: 3, patternIndex: 9 },
      { name: "variable", start: 0, end: 3, patternIndex: 0 },
    ]);
    expect(result.tokens[0]?.[0]?.color).toBe(colour("type"));
  });

  it("lets a higher #set! priority win over a later, inner capture", () => {
    const result = paint("ab", [
      { name: "comment", start: 0, end: 2, patternIndex: 0, priority: 101 },
      { name: "variable", start: 1, end: 2, patternIndex: 3 },
    ]);
    expect(result.tokens[0]?.map((token) => token.color)).toEqual([colour("comment")]);
  });

  it("skips private and unstyled captures, and keeps italic from the layer below", () => {
    const result = paint("ab", [
      { name: "comment", start: 0, end: 2, patternIndex: 0 },
      { name: "_name", start: 0, end: 2, patternIndex: 1 },
      { name: "spell", start: 0, end: 2, patternIndex: 2 },
    ]);
    expect(result.tokens[0]?.[0]?.htmlStyle).toMatchObject({
      "--shiki-dark": colour("comment"),
      "font-style": "italic",
    });
  });
});

describe("styleForCapture", () => {
  it("falls back from a specific capture to its parent, like Neovim", () => {
    expect(colour("function.method.call.zzz")).toBe(colour("function"));
    expect(styleForCapture("nosuchgroup", "go")).toBeUndefined();
  });
});

describe("treeSitterLanguage", () => {
  it("maps fence and Shiki names onto grammars, and nothing else", () => {
    expect(treeSitterLanguage("ts")).toBe("typescript");
    expect(treeSitterLanguage("shellscript")).toBe("bash");
    expect(treeSitterLanguage("JSX")).toBe("javascript");
    expect(treeSitterLanguage("yaml")).toBeNull();
    expect(treeSitterLanguage("toString")).toBeNull();
  });
});
