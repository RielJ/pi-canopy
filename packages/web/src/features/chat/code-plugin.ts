/**
 * Code highlighting for transcripts (FR-30): `@streamdown/code` (Shiki), held back while a fence is
 * still streaming. Nothing of Shiki is in the main bundle: the plugin and Shiki's engine load on the
 * first closed fence, and each grammar and theme loads on first use, as its own chunk.
 */
import type { CodeHighlighterPlugin, HighlightResult, ThemeInput } from "streamdown";
import { CANOPY_DARK_THEME } from "./code-theme";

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

export const codePlugin: CodeHighlighterPlugin = holdUntilClosed(lazyCodePlugin());
