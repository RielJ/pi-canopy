import type { HighlightToken } from "streamdown";

/** The token styles streamdown's code blocks use, so code reads the same everywhere in both themes. */
function tokenStyle(token: HighlightToken): Record<string, string> {
  const style: Record<string, string> = {};
  if (token.color !== undefined) style["--sdm-c"] = token.color;
  for (const [key, value] of Object.entries(token.htmlStyle ?? {})) {
    if (key === "color") style["--sdm-c"] = value;
    else if (key !== "background-color") style[key] = value;
  }
  return style;
}

/** One line of highlighted code. */
export function CodeTokens({ tokens }: { tokens: readonly HighlightToken[] }) {
  return tokens.map((token, index) => (
    <span
      key={index}
      className="text-[var(--sdm-c,inherit)] dark:text-[var(--shiki-dark,var(--sdm-c,inherit))]"
      style={tokenStyle(token)}
    >
      {token.content}
    </span>
  ));
}
