import type { ThemeInput } from "streamdown";

/**
 * The transcript's dark Shiki theme, from the reference: comments italic and muted, keywords in the
 * teal accent, everything else close to the body text. Shiki needs literal colours, so these mirror the
 * `.dark` tokens in `app/index.css` (foreground, muted-foreground, primary) as hex.
 */
export const CANOPY_DARK_THEME = {
  name: "canopy-dark",
  type: "dark",
  colors: { "editor.background": "#050b11", "editor.foreground": "#efebe2" },
  tokenColors: [
    { settings: { foreground: "#efebe2" } },
    {
      scope: ["comment", "punctuation.definition.comment", "string.comment"],
      settings: { foreground: "#838d98", fontStyle: "italic" },
    },
    {
      scope: [
        "keyword",
        "storage",
        "storage.type",
        "storage.modifier",
        "keyword.control",
        "entity.name.tag",
      ],
      settings: { foreground: "#67d2cc" },
    },
    {
      scope: ["keyword.operator", "punctuation", "meta.brace"],
      settings: { foreground: "#aab2ba" },
    },
    {
      scope: ["string", "string.quoted", "string.template", "markup.inline.raw"],
      settings: { foreground: "#e6c58f" },
    },
    {
      scope: [
        "constant",
        "constant.numeric",
        "constant.language",
        "support.constant",
        "entity.other.attribute-name",
      ],
      settings: { foreground: "#f9a870" },
    },
    {
      scope: ["entity.name.type", "entity.name.class", "support.type", "support.class"],
      settings: { foreground: "#a7bbf9" },
    },
    {
      scope: ["entity.name.function", "support.function", "meta.function-call.generic"],
      settings: { foreground: "#c1e1c6" },
    },
    { scope: ["markup.heading", "markup.bold"], settings: { fontStyle: "bold" } },
    { scope: ["markup.italic"], settings: { fontStyle: "italic" } },
  ],
} satisfies ThemeInput;
