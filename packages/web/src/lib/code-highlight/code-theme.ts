import type { ThemeInput } from "streamdown";

/**
 * The transcript's dark Shiki theme, from the reference: comments italic and muted, keywords in the
 * accent, everything else close to the body text. Shiki needs literal colours, so these mirror the
 * `.dark` tokens in `app/index.css` (foreground, muted-foreground, primary) as hex.
 */
export const CANOPY_DARK_THEME = {
  name: "canopy-dark",
  type: "dark",
  colors: { "editor.background": "#0a0a0a", "editor.foreground": "#ebe8e5" },
  tokenColors: [
    { settings: { foreground: "#ebe8e5" } },
    {
      scope: ["comment", "punctuation.definition.comment", "string.comment"],
      settings: { foreground: "#8f8984", fontStyle: "italic" },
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
      settings: { foreground: "#ff8f57" },
    },
    {
      scope: ["keyword.operator", "punctuation", "meta.brace"],
      settings: { foreground: "#b3ada8" },
    },
    {
      scope: ["string", "string.quoted", "string.template", "markup.inline.raw"],
      settings: { foreground: "#b5d9a8" },
    },
    {
      scope: [
        "constant",
        "constant.numeric",
        "constant.language",
        "support.constant",
        "entity.other.attribute-name",
      ],
      settings: { foreground: "#f2bc8d" },
    },
    {
      scope: ["entity.name.type", "entity.name.class", "support.type", "support.class"],
      settings: { foreground: "#9fcbe8" },
    },
    {
      scope: ["entity.name.function", "support.function", "meta.function-call.generic"],
      settings: { foreground: "#f0dcb4" },
    },
    { scope: ["markup.heading", "markup.bold"], settings: { fontStyle: "bold" } },
    { scope: ["markup.italic"], settings: { fontStyle: "italic" } },
  ],
} satisfies ThemeInput;
