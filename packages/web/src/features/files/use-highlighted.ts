import { CODE_THEMES, codePlugin, plainResult } from "@/lib/code-highlight/code-plugin";
import { useEffect, useState } from "react";
import type { BundledLanguage, HighlightResult } from "streamdown";

/**
 * `code` as lines of tokens: plain at once, then Shiki-coloured with the transcript's highlighter
 * and themes once the grammar has loaded. A null language stays plain.
 */
export function useHighlighted(code: string, language: BundledLanguage | null): HighlightResult {
  const [highlighted, setHighlighted] = useState<{
    code: string;
    language: BundledLanguage;
    result: HighlightResult;
  } | null>(null);

  useEffect(() => {
    if (language === null) return;
    let live = true;
    const done = (result: HighlightResult) => {
      if (live) setHighlighted({ code, language, result });
    };
    const result = codePlugin.highlight({ code, language, themes: CODE_THEMES }, done);
    if (result !== null) done(result);
    return () => {
      live = false;
    };
  }, [code, language]);

  if (highlighted !== null && highlighted.code === code && highlighted.language === language) {
    return highlighted.result;
  }
  return plainResult(code);
}
