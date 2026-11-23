import { Streamdown, type PluginConfig } from "streamdown";
import { codePlugin } from "./code-plugin";

/** The code plugin also supplies the Shiki themes (streamdown asks `getThemes()`). */
const PLUGINS: PluginConfig = { code: codePlugin };

/** Markdown with GFM and Shiki (FR-30). `streaming` repairs unclosed syntax as tokens arrive. */
export function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  return (
    <Streamdown
      className="chat-markdown min-w-0 break-words"
      mode={streaming ? "streaming" : "static"}
      isAnimating={streaming}
      parseIncompleteMarkdown={streaming}
      plugins={PLUGINS}
      controls={{ code: { copy: true, download: false }, table: false, mermaid: false }}
      lineNumbers={false}
    >
      {text}
    </Streamdown>
  );
}
