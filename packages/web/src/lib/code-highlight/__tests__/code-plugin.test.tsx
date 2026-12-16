import { waitFor } from "@testing-library/react";
import type { CodeHighlighterPlugin, HighlightResult } from "streamdown";
import { describe, expect, it, vi } from "vitest";
import {
  CODE_THEMES,
  holdUntilClosed,
  lazyCodePlugin,
  plainResult,
  treeSitterFirst,
} from "../code-plugin";
import type { TreeSitterHighlighter } from "../tree-sitter/highlighter";

function fakeBase(
  answer: (
    ...args: Parameters<CodeHighlighterPlugin["highlight"]>
  ) => HighlightResult | null = () => null,
): CodeHighlighterPlugin {
  return {
    name: "shiki",
    type: "code-highlighter",
    getSupportedLanguages: () => ["ts"],
    getThemes: () => ["github-light", "github-dark"],
    supportsLanguage: () => true,
    highlight: vi.fn<CodeHighlighterPlugin["highlight"]>(answer),
  };
}

describe("holdUntilClosed", () => {
  it("answers an open fence with plain text and never calls Shiki", () => {
    const base = fakeBase();
    const result = holdUntilClosed(base).highlight({
      code: "const a = 1;\nconst b",
      isIncomplete: true,
      language: "ts",
      themes: ["github-light", "github-dark"],
    });
    expect(base.highlight).not.toHaveBeenCalled();
    expect(result).toEqual(plainResult("const a = 1;\nconst b"));
    expect(result?.tokens.map((line) => line[0]?.content)).toEqual(["const a = 1;", "const b"]);
  });

  it("passes a closed fence to Shiki", () => {
    const base = fakeBase();
    const callback = vi.fn<(result: HighlightResult) => void>();
    holdUntilClosed(base).highlight(
      { code: "x", isIncomplete: false, language: "ts", themes: ["github-light", "github-dark"] },
      callback,
    );
    expect(base.highlight).toHaveBeenCalledWith(
      expect.objectContaining({ code: "x", isIncomplete: false }),
      callback,
    );
  });
});

describe("lazyCodePlugin", () => {
  const options = () => ({
    code: "x",
    language: "ts" as const,
    themes: ["github-light", "github-dark"] satisfies [string, string],
  });

  it("loads Shiki once, on the first highlight, and hands the result to the callback", async () => {
    const result = plainResult("x");
    const real = fakeBase(() => result);
    const load = vi.fn<() => Promise<CodeHighlighterPlugin>>(async () => real);
    const plugin = lazyCodePlugin(load);
    expect(plugin.getThemes()).toEqual(CODE_THEMES);
    expect(load).not.toHaveBeenCalled();

    const callback = vi.fn<(result: HighlightResult) => void>();
    expect(plugin.highlight(options(), callback)).toBeNull();
    plugin.highlight(options(), callback);
    await waitFor(() => expect(callback).toHaveBeenCalledWith(result));
    expect(load).toHaveBeenCalledTimes(1);

    expect(plugin.highlight(options(), callback)).toBe(result);
  });

  it("leaves code plain when the load fails", async () => {
    const plugin = lazyCodePlugin(async () => {
      throw new Error("chunk failed");
    });
    const callback = vi.fn<(result: HighlightResult) => void>();
    expect(plugin.highlight(options(), callback)).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(callback).not.toHaveBeenCalled();
  });
});

describe("treeSitterFirst", () => {
  const themes = CODE_THEMES;
  const painted = (code: string): HighlightResult => ({ ...plainResult(code), fg: "tree-sitter" });

  /** A tree-sitter stand-in whose grammars load when `load()` is called. */
  function fakeTreeSitter(outcome: "loads" | "fails" = "loads") {
    let loaded = false;
    let settle: () => void = () => {};
    const ready = new Promise<void>((resolve, reject) => {
      settle = () => {
        loaded = outcome === "loads";
        if (outcome === "loads") resolve();
        else reject(new Error("offline"));
      };
    });
    ready.catch(() => {});
    const highlighter: TreeSitterHighlighter = {
      ready: vi.fn<TreeSitterHighlighter["ready"]>(() => ready),
      highlightNow: vi.fn<TreeSitterHighlighter["highlightNow"]>((code) =>
        loaded ? painted(code) : null,
      ),
    };
    return { highlighter, load: () => settle() };
  }

  it("sends a language without a grammar straight to Shiki", () => {
    const base = fakeBase(({ code }) => plainResult(code));
    const { highlighter } = fakeTreeSitter();
    const result = treeSitterFirst(base, highlighter).highlight({
      code: "a: 1",
      language: "yaml",
      themes,
    });
    expect(base.highlight).toHaveBeenCalledTimes(1);
    expect(highlighter.ready).not.toHaveBeenCalled();
    expect(result).toEqual(plainResult("a: 1"));
  });

  it("colours a grammar language with tree-sitter once it loads, then answers at once", async () => {
    const base = fakeBase();
    const { highlighter, load } = fakeTreeSitter();
    const plugin = treeSitterFirst(base, highlighter);
    const callback = vi.fn<(result: HighlightResult) => void>();

    expect(plugin.highlight({ code: "fn main() {}", language: "rs", themes }, callback)).toBeNull();
    expect(highlighter.ready).toHaveBeenCalledWith("rust");
    load();
    await waitFor(() => expect(callback).toHaveBeenCalledWith(painted("fn main() {}")));

    expect(plugin.highlight({ code: "let x = 1;", language: "rust", themes })).toEqual(
      painted("let x = 1;"),
    );
    expect(base.highlight).not.toHaveBeenCalled();
  });

  it("reuses a result for the same code instead of parsing again", () => {
    const { highlighter, load } = fakeTreeSitter();
    load();
    const plugin = treeSitterFirst(fakeBase(), highlighter);
    return Promise.resolve().then(() => {
      plugin.highlight({ code: "x = 1", language: "python", themes });
      plugin.highlight({ code: "x = 1", language: "py", themes });
      expect(highlighter.highlightNow).toHaveBeenCalledTimes(1);
    });
  });

  it("falls back to Shiki when the grammar fails to load", async () => {
    const base = fakeBase(({ code }) => plainResult(code));
    const { highlighter, load } = fakeTreeSitter("fails");
    const callback = vi.fn<(result: HighlightResult) => void>();
    treeSitterFirst(base, highlighter).highlight(
      { code: "package x", language: "go", themes },
      callback,
    );
    load();
    await waitFor(() => expect(callback).toHaveBeenCalledWith(plainResult("package x")));
    expect(base.highlight).toHaveBeenCalledTimes(1);
  });
});
