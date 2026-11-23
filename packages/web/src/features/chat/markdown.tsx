import { FileLink, parseFileRef } from "@/features/files";
import type { ComponentProps } from "react";
import { defaultComponents, Streamdown, type Components, type PluginConfig } from "streamdown";
import { codePlugin } from "@/lib/code-highlight/code-plugin";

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

const DefaultCode = defaultComponents.code;

/**
 * Inline code in model text: a file path (spec W10.7) opens the file viewer; anything else is the
 * usual chip. Streamdown calls this only for inline code, never for a fenced block.
 */
function FileInlineCode(props: ComponentProps<typeof DefaultCode>) {
  const { children } = props;
  const fileRef = typeof children === "string" ? parseFileRef(children) : null;
  const plain = <DefaultCode {...props} />;
  if (fileRef === null) return plain;
  return (
    <FileLink fileRef={fileRef} fallback={plain}>
      {children}
    </FileLink>
  );
}

/** Overrides for model text: file paths in inline code are links. */
const MODEL_COMPONENTS: Components = { inlineCode: FileInlineCode };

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
      components={typed ? TYPED_COMPONENTS : MODEL_COMPONENTS}
      controls={{ code: { copy: true, download: false }, table: false, mermaid: false }}
      lineNumbers={false}
    >
      {text}
    </Streamdown>
  );
}
