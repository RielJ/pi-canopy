import theme from "./nvim/theme.json";

/**
 * Colours for tree-sitter captures, exported from the user's Neovim (`nvim/theme.json`, made by
 * `scripts/nvim-highlights.ts`), so code reads as it does in the editor. Code is always on a dark
 * surface, so each style has one colour for both light and dark mode.
 */
export interface CaptureStyle {
  readonly color: string;
  readonly italic?: boolean;
  readonly bold?: boolean;
}

/** The colourscheme's name, for the record. */
export const CODE_THEME_NAME: string = theme.name;

/** Text no capture colours: Neovim's `Normal` foreground. */
export const CODE_FOREGROUND: string = theme.fg;

const GROUPS: ReadonlyMap<string, CaptureStyle> = new Map(
  Object.entries(theme.groups).map(([name, group]) => [
    name,
    {
      color: group.fg,
      italic: "italic" in group ? group.italic : undefined,
      bold: "bold" in group ? group.bold : undefined,
    },
  ]),
);

/**
 * The style Neovim gives `@capture` in `language`: `@capture.language` first, then the capture
 * with its last segment dropped until a group is found (`@function.method.call` → `@function`).
 * Undefined for captures that draw nothing: `_private` ones, `@spell`, and names without a group.
 */
export function styleForCapture(capture: string, language: string): CaptureStyle | undefined {
  if (capture.startsWith("_")) return undefined;
  const specific = GROUPS.get(`${capture}.${language}`);
  if (specific !== undefined) return specific;
  for (let name = capture; ; name = name.slice(0, name.lastIndexOf("."))) {
    const style = GROUPS.get(name);
    if (style !== undefined) return style;
    if (!name.includes(".")) return undefined;
  }
}
