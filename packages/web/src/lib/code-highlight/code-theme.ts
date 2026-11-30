import type { ThemeInput } from "streamdown";

/**
 * The transcript's dark Shiki theme, from the reference: comments italic and muted, keywords in the
 * lichen accent, everything else close to the body text. Shiki needs literal colours, so these mirror the
 * `.dark` tokens in `app/index.css` (foreground, muted-foreground, primary) as hex.
 */
export const CANOPY_DARK_THEME = {
  name: "canopy-dark",
  type: "dark",
  colors: { "editor.background": "#040907", "editor.foreground": "#ecf0e8" },
  tokenColors: [
    { settings: { foreground: "#ecf0e8" } },
    {
      scope: ["comment", "punctuation.definition.comment", "string.comment"],
      settings: { foreground: "#7c8a82", fontStyle: "italic" },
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
      settings: { foreground: "#c1e069" },
    },
    {
      scope: ["keyword.operator", "punctuation", "meta.brace"],
      settings: { foreground: "#a9b5aa" },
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
      settings: { foreground: "#f6ab6b" },
    },
    {
      scope: ["entity.name.type", "entity.name.class", "support.type", "support.class"],
      settings: { foreground: "#77cce6" },
    },
    {
      scope: ["entity.name.function", "support.function", "meta.function-call.generic"],
      settings: { foreground: "#afe5d5" },
    },
    { scope: ["markup.heading", "markup.bold"], settings: { fontStyle: "bold" } },
    { scope: ["markup.italic"], settings: { fontStyle: "italic" } },
  ],
} satisfies ThemeInput;
