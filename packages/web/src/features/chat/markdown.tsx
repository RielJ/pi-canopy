import type { ComponentProps } from "react";
import { defaultComponents, Streamdown, type Components, type PluginConfig } from "streamdown";
import { codePlugin } from "./code-plugin";

/** The code plugin also supplies the Shiki themes (streamdown asks `getThemes()`). */
const PLUGINS: PluginConfig = { code: codePlugin };

const DefaultLink = defaultComponents.a;

/**
 * A link GFM found by itself in bare text (`x+y@a.b_c` in an npm store path), not one the writer
 * marked up: its `mailto:` target is exactly its visible text. Typed text keeps those as text.
 */
function TypedTextLink(props: ComponentProps<typeof DefaultLink>) {
  const { href, children } = props;
  if (typeof href === "string" && typeof children === "string" && href === `mailto:${children}`) {
    return children;
  }
  return <DefaultLink {...props} />;
}

/** Overrides for what the user typed: bare-text addresses stay text. */
const TYPED_COMPONENTS: Components = { a: TypedTextLink };

/**
 * Markdown with GFM and Shiki (FR-30). `streaming` repairs unclosed syntax as tokens arrive.
 * `typed` marks text the user typed, where GFM's bare-email autolinks are almost always wrong.
 */
export function Markdown({
  text,
  streaming = false,
  typed = false,
}: {
  text: string;
  streaming?: boolean;
  typed?: boolean;
}) {
  return (
    <Streamdown
      className="chat-markdown min-w-0 break-words"
      mode={streaming ? "streaming" : "static"}
      isAnimating={streaming}
      parseIncompleteMarkdown={streaming}
      plugins={PLUGINS}
      components={typed ? TYPED_COMPONENTS : undefined}
      controls={{ code: { copy: true, download: false }, table: false, mermaid: false }}
      lineNumbers={false}
    >
      {text}
    </Streamdown>
  );
}
