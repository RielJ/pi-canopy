/**
 * Code highlighting for transcripts (FR-30), the file viewer and tool blocks, held back while a
 * fence is still streaming. Languages with a tree-sitter grammar (see `tree-sitter/grammars.ts`) are
 * coloured from their syntax tree; every other language goes to `@streamdown/code` (Shiki). Nothing
 * of either is in the main bundle: runtimes, grammars and themes load on first use, as own chunks.
 */
import type { CodeHighlighterPlugin, HighlightResult, ThemeInput } from "streamdown";
import { CANOPY_DARK_THEME } from "./code-theme";
import { treeSitterLanguage } from "./tree-sitter/grammars";
import { treeSitter, type TreeSitterHighlighter } from "./tree-sitter/highlighter";

/** Dark first-class (the app is dark); the light theme is what Shiki emits as the base colour. */
const LIGHT_THEME = "github-light";
const DARK_THEME = CANOPY_DARK_THEME;
export const CODE_THEMES: [ThemeInput, ThemeInput] = [LIGHT_THEME, DARK_THEME];

/**
 * The block's code as one plain token per line, the same shape streamdown shows before a result
 * arrives (trailing newlines trimmed).
 */
export function plainResult(code: string): HighlightResult {
  const trimmed = code.replace(/\n+$/, "");
  return {
    bg: "transparent",
    fg: "inherit",
    tokens: trimmed
      .split("\n")
      .map((line) => [
        { content: line, color: "inherit", bgColor: "transparent", htmlStyle: {}, offset: 0 },
      ]),
  };
}

/**
 * `base`, except that an open fence (`isIncomplete`) gets plain text and never reaches Shiki.
 *
 * It returns a plain result rather than null: streamdown keeps its last result when `highlight()`
 * returns null, so null would freeze a streaming block at its first chunk.
 */
export function holdUntilClosed(base: CodeHighlighterPlugin): CodeHighlighterPlugin {
  return {
    name: base.name,
    type: base.type,
    getSupportedLanguages: () => base.getSupportedLanguages(),
    getThemes: () => base.getThemes(),
    supportsLanguage: (language) => base.supportsLanguage(language),
    highlight: (options, callback) =>
      options.isIncomplete === true ? plainResult(options.code) : base.highlight(options, callback),
  };
}

/**
 * `@streamdown/code`, imported on the first `highlight()` call. Until it has loaded, `highlight()`
 * returns null (streamdown shows the code plain) and hands the result to streamdown's callback once
 * it exists. `supportsLanguage` says yes until then; the real plugin falls back to plain text for a
 * language Shiki lacks.
 */
export function lazyCodePlugin(
  load: () => Promise<CodeHighlighterPlugin> = async () =>
    (await import("@streamdown/code")).createCodePlugin({ themes: [LIGHT_THEME, DARK_THEME] }),
): CodeHighlighterPlugin {
  let loaded: CodeHighlighterPlugin | undefined;
  let loading: Promise<CodeHighlighterPlugin> | undefined;
  const ready = () => {
    loading ??= load().then((plugin) => (loaded = plugin));
    return loading;
  };

  return {
    name: "shiki",
    type: "code-highlighter",
    getThemes: () => loaded?.getThemes() ?? CODE_THEMES,
    getSupportedLanguages: () => loaded?.getSupportedLanguages() ?? [],
    supportsLanguage: (language) => loaded?.supportsLanguage(language) ?? true,
    highlight: (options, callback) => {
      if (loaded !== undefined) return loaded.highlight(options, callback);
      ready().then(
        (plugin) => {
          const result = plugin.highlight(options, callback);
          if (result !== null) callback?.(result);
        },
        // A failed load (offline, a stale chunk after a deploy) leaves the code plain, which is
        // still correct; the next highlight call does not retry within this page load.
        () => {},
      );
      return null;
    },
  };
}

/** How many tree-sitter results to keep, so a remounted block or a re-opened file skips the parse. */
const CACHE_SIZE = 48;

/**
 * `fallback`, except that a language tree-sitter has a grammar for is coloured by tree-sitter. While
 * that grammar loads, `highlight()` returns null and hands the result to the callback. If it fails to
 * load, the block goes to `fallback` instead, so the code still gets Shiki's colours.
 */
export function treeSitterFirst(
  fallback: CodeHighlighterPlugin,
  highlighter: TreeSitterHighlighter = treeSitter,
): CodeHighlighterPlugin {
  const cache = new Map<string, HighlightResult>();
  const remember = (key: string, result: HighlightResult) => {
    cache.set(key, result);
    if (cache.size > CACHE_SIZE) {
      const oldest = cache.keys().next();
      if (oldest.done !== true) cache.delete(oldest.value);
    }
    return result;
  };

  return {
    // streamdown types the name as the literal "shiki".
    name: fallback.name,
    type: fallback.type,
    getThemes: () => fallback.getThemes(),
    getSupportedLanguages: () => fallback.getSupportedLanguages(),
    supportsLanguage: (language) =>
      treeSitterLanguage(language) !== null || fallback.supportsLanguage(language),
    highlight: (options, callback) => {
      const language = treeSitterLanguage(options.language);
      if (language === null) return fallback.highlight(options, callback);

      const key = `${language}\0${options.code}`;
      const cached = cache.get(key);
      if (cached !== undefined) {
        // Re-insert, so the map's order stays least recently used first.
        cache.delete(key);
        return remember(key, cached);
      }
      const now = highlighter.highlightNow(options.code, language);
      if (now !== null) return remember(key, now);

      highlighter.ready(language).then(
        () => {
          const result = highlighter.highlightNow(options.code, language);
          if (result !== null) callback?.(remember(key, result));
        },
        () => {
          const result = fallback.highlight(options, callback);
          if (result !== null) callback?.(result);
        },
      );
      return null;
    },
  };
}

export const codePlugin: CodeHighlighterPlugin = holdUntilClosed(treeSitterFirst(lazyCodePlugin()));
