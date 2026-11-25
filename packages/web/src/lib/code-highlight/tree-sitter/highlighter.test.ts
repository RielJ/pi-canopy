import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import type { HighlightResult } from "streamdown";
import { describe, expect, it } from "vitest";
import { styleForCapture } from "./capture-theme";
import { GRAMMARS, treeSitterLanguage, type TreeSitterLanguage } from "./grammars";
import { createTreeSitterHighlighter } from "./highlighter";
import { paint } from "./paint";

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

const dark = (capture: string) => styleForCapture(capture)?.dark;

describe("tree-sitter highlighting", () => {
  it("colours Go methods, fields and types by what they are", async () => {
    const result = await highlight(
      "package x\n\ntype Stats struct { Hits uint64 }\n\nfunc (s Stats) Rate() float64 { return float64(s.Hits) }\n",
      "go",
    );
    expect(darkColour(result, "Rate")).toBe(dark("function.method"));
    expect(darkColour(result, "Hits")).toBe(dark("property"));
    expect(darkColour(result, "Stats")).toBe(dark("type"));
    expect(darkColour(result, "func")).toBe(dark("keyword"));
  });

  it("prefers the specific capture over Python's leading (identifier) @variable", async () => {
    const result = await highlight(
      "class Severity(Enum):\n    def parse(self, text):\n        print(len(text))\n        return MAX_BATCH\n",
      "python",
    );
    expect(darkColour(result, "print")).toBe(dark("function.builtin"));
    expect(darkColour(result, "MAX_BATCH")).toBe(dark("constant"));
    expect(darkColour(result, "Severity")).toBe(dark("constructor"));
    expect(darkColour(result, "parse")).toBe(dark("function"));
  });

  it("colours TypeScript constants, properties and parameters", async () => {
    const result = await highlight(
      "const PRIORITY = { low: 1 };\nfunction push(item: string): void { console.log(item); }\n",
      "typescript",
    );
    expect(darkColour(result, "PRIORITY")).toBe(dark("constant"));
    expect(darkColour(result, "low")).toBe(dark("property"));
    expect(darkColour(result, "item")).toBe(dark("variable.parameter"));
    expect(darkColour(result, "log")).toBe(dark("function.method"));
    expect(darkColour(result, "string")).toBe(dark("type.builtin"));
  });

  it("keeps offsets right after non-ASCII text", async () => {
    const result = await highlight('const label = "héllo 🌳";\nconst done = true;\n', "typescript");
    expect(darkColour(result, '"héllo 🌳"')).toBe(dark("string"));
    expect(darkColour(result, "true")).toBe(dark("constant.builtin"));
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

  it("lets an inner capture paint over its parent", () => {
    // "a\nb" as a string node, with the escape \n inside it.
    const code = '"a\\nb"';
    const result = paint(code, [
      { name: "string", start: 0, end: code.length, patternIndex: 0 },
      { name: "escape", start: 2, end: 4, patternIndex: 1 },
    ]);
    expect(
      result.tokens[0]?.map((token) => [token.content, token.htmlStyle?.["--shiki-dark"]]),
    ).toEqual([
      ['"a', dark("string")],
      ["\\n", dark("escape")],
      ['b"', dark("string")],
    ]);
  });

  it("marks comments italic", () => {
    const result = paint("// hi", [{ name: "comment", start: 0, end: 5, patternIndex: 0 }]);
    expect(result.tokens[0]?.[0]?.htmlStyle).toMatchObject({ "font-style": "italic" });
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
